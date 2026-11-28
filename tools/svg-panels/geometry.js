// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Pure geometry for svg panels, no DOM: path parsing, flattening, and
// turning a set of strokes into the closed areas between them.
//
// Method: every stroke is flattened to straight segments along its centre
// line. Segments are split wherever they cross or come within the gap
// tolerance of each other, nearby points are merged, loose ends are pruned,
// and the faces of the resulting planar graph are traced. Each bounded face
// is a panel; a separate drawing inside a panel becomes a hole in it.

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

/** Flattens path data into polylines (flat [x0, y0, x1, y1, ...] arrays) within `tol` of the curve. */
export function flattenPath(d, tol) {
  const lines = [];
  let cur = null;
  let x = 0, y = 0, sx = 0, sy = 0, cx = 0, cy = 0, prev = '';
  const end = () => { if (cur && cur.length >= 4) lines.push(cur); cur = null; };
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
      case 'Z': if (cur && (x !== sx || y !== sy)) to(sx, sy); end(); x = sx; y = sy; break;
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

function contains(r, x, y) {
  let inside = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const yi = r[i + 1], yj = r[j + 1];
    if ((yi > y) !== (yj > y) && x < ((r[j] - r[i]) * (y - yi)) / (yj - yi) + r[i]) inside = !inside;
  }
  return inside;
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

/**
 * Finds the closed areas between strokes.
 * lines: polylines as flat [x0, y0, x1, y1, ...] arrays.
 * gap: ends and strokes closer than this are joined (drawing units).
 * Returns { panels: [{ rings: [outer, ...holes], area }], stats }.
 */
export function panelize(lines, { gap = 0 } = {}) {
  lines = lines.filter((p) => p.length >= 4 && p.every(Number.isFinite));
  const b = bounds(lines);
  const diag = Number.isFinite(b.minX) ? Math.hypot(b.maxX - b.minX, b.maxY - b.minY) : 0;
  const empty = { panels: [], stats: { strokes: lines.length, segments: 0, panels: 0 } };
  if (!diag) return empty;
  const eps = Math.max(gap, diag * 1e-9);

  // Points and segments. Segment k runs from point sa[k] to sb[k], with
  // arc-length positions s0..s1 along its own stroke (sl).
  const px = [], py = [];
  const sa = [], sb = [], sl = [], s0 = [], s1 = [];
  lines.forEach((p, li) => {
    let prevId = -1, len = 0;
    for (let i = 0; i < p.length; i += 2) {
      const id = px.push(p[i]) - 1; py.push(p[i + 1]);
      if (prevId >= 0) {
        const l = Math.hypot(px[id] - px[prevId], py[id] - py[prevId]);
        if (l === 0) { px.pop(); py.pop(); continue; }
        sa.push(prevId); sb.push(id); sl.push(li); s0.push(len); len += l; s1.push(len);
      }
      prevId = id;
    }
  });
  const nSeg = sa.length;
  const nPt = px.length;

  // Union-find over points. A merged group never grows wider than 2 * eps,
  // so dense strokes running side by side can't chain into one point.
  const parent = [];
  const gx0 = [], gy0 = [], gx1 = [], gy1 = [];
  const addRoot = (i) => { parent[i] = i; gx0[i] = gx1[i] = px[i]; gy0[i] = gy1[i] = py[i]; };
  for (let i = 0; i < px.length; i++) addRoot(i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const union = (i, j) => {
    i = find(i); j = find(j);
    if (i === j) return true;
    const x0 = Math.min(gx0[i], gx0[j]), x1 = Math.max(gx1[i], gx1[j]);
    const y0 = Math.min(gy0[i], gy0[j]), y1 = Math.max(gy1[i], gy1[j]);
    if (x1 - x0 > 2 * eps || y1 - y0 > 2 * eps) return false;
    parent[j] = i; gx0[i] = x0; gx1[i] = x1; gy0[i] = y0; gy1[i] = y1;
    return true;
  };

  // Split points per segment: [t, pointId] pairs.
  const splits = Array.from({ length: nSeg }, () => []);

  // Uniform grid; each segment is entered in the cells it passes through.
  let total = 0;
  for (let k = 0; k < nSeg; k++) total += s1[k] - s0[k];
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
        // Gap closing and touching strokes, except between neighbouring
        // parts of one stroke, which would otherwise fold dense curves up.
        if (sl[i] === sl[j] && Math.max(s0[j] - s1[i], s0[i] - s1[j]) < 4 * eps) continue;
        near(a, j); near(bb, j); near(c, i); near(d, i);
      }
    }
  }

  // Crossing points join any point within eps of them, so crossings that
  // land on or next to a vertex or another crossing become one node.
  const pgrid = new Map();
  const pcell = Math.max(eps, diag * 1e-7);
  const pcols = Math.ceil((b.maxX - b.minX) / pcell) + 3;
  const pkey = (gx, gy) => gy * pcols + gx;
  for (let i = 0; i < px.length; i++) {
    const gx = Math.floor((px[i] - b.minX) / pcell) + 1, gy = Math.floor((py[i] - b.minY) / pcell) + 1;
    if (i >= nPt) {
      addRoot(i);
      search: for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          for (const j of pgrid.get(pkey(gx + ox, gy + oy)) || []) {
            if (Math.hypot(px[j] - px[i], py[j] - py[i]) <= eps && union(j, i)) break search;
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

  // Edges between merged nodes, without duplicates.
  const adj = Array.from({ length: nx.length }, () => new Set());
  for (let k = 0; k < nSeg; k++) {
    const pts = [[0, sa[k]], ...splits[k], [1, sb[k]]].sort((p, q) => p[0] - q[0]);
    for (let i = 1; i < pts.length; i++) {
      const u = nodeOf[pts[i - 1][1]], v = nodeOf[pts[i][1]];
      if (u !== v) { adj[u].add(v); adj[v].add(u); }
    }
  }

  // Prune loose ends (overshoots, stray lines) until every node closes a loop.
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
  const ring = adj.map((set, v) => [...set].sort((p, q) => Math.atan2(ny[p] - ny[v], nx[p] - nx[v]) - Math.atan2(ny[q] - ny[v], nx[q] - nx[v])));
  const pos = ring.map((list) => new Map(list.map((u, i) => [u, i])));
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
      let v = v0, e = e0, guard = 0;
      while (!used[v][e] && guard++ < 4 * nx.length + 8) {
        used[v][e] = 1;
        r.push(nx[v], ny[v]);
        const u = ring[v][e];
        const k = pos[u].get(v);
        e = (k - 1 + ring[u].length) % ring[u].length;
        v = u;
      }
      faces.push({ r, area: signedArea(r), comp: comp[v0] });
    }
  }

  const minArea = eps * eps;
  const panels = faces.filter((f) => f.area > minArea).map((f) => ({ rings: [f.r], area: f.area, comp: f.comp, box: bounds([f.r]) }));
  const outers = faces.filter((f) => f.area < 0);

  // A separate drawing inside a panel cuts a hole in it.
  for (const o of outers) {
    const x = o.r[0], y = o.r[1];
    let best = null;
    for (const p of panels) {
      if (p.comp === o.comp || x < p.box.minX || x > p.box.maxX || y < p.box.minY || y > p.box.maxY) continue;
      if ((!best || p.area < best.area) && contains(p.rings[0], x, y)) best = p;
    }
    if (best) best.holes = [...(best.holes || []), o];
  }
  for (const p of panels) for (const o of p.holes || []) { p.rings.push(o.r); p.net = (p.net ?? p.area) + o.area; }

  panels.sort((p, q) => (p.box.minY - q.box.minY) || (p.box.minX - q.box.minX));
  return {
    panels: panels.map((p) => ({ rings: p.rings, area: p.net ?? p.area })),
    stats: { strokes: lines.length, segments: nSeg, panels: panels.length },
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
 * Builds the output document.
 * frame: { viewBox, width, height } copied from the source (any may be missing).
 * fill: 'varied' or 'plain'.
 */
export function buildSvg(panels, { frame = {}, fill = 'varied', size = 0 } = {}) {
  let { viewBox, width, height } = frame;
  if (!viewBox) {
    const all = panels.map((p) => p.rings[0]);
    const b = bounds(all);
    const w = parseFloat(width), hh = parseFloat(height);
    if (w > 0 && hh > 0) viewBox = `0 0 ${w} ${hh}`;
    else if (Number.isFinite(b.minX)) viewBox = `${b.minX} ${b.minY} ${b.maxX - b.minX} ${b.maxY - b.minY}`;
  }
  const decimals = Math.min(6, Math.max(0, 4 - Math.floor(Math.log10(size || 1000))));
  const attrs = [
    'xmlns="http://www.w3.org/2000/svg"',
    viewBox && `viewBox="${esc(viewBox)}"`,
    width && `width="${esc(width)}"`,
    height && `height="${esc(height)}"`,
  ].filter(Boolean).join(' ');
  const body = panels.map((p, i) => `<path id="panel-${i + 1}" fill="${fill === 'plain' ? PLAIN_FILL : panelColour(i)}" d="${ringsToPath(p.rings, decimals)}"/>`).join('\n');
  return `<svg ${attrs}>\n<g id="panels" fill-rule="evenodd" stroke="none">\n${body}\n</g>\n</svg>\n`;
}
