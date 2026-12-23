// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// SVG shapes and path data as polylines, no DOM (svg panels, lamp panels).

const NUM = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;
export const numbers = (s) => (String(s).match(NUM) || []).map(Number);
const MAX_STEPS = 512;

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
