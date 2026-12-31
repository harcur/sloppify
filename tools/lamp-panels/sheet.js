// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

/**
 * The cutting pattern as SVG, laid out like the lamp seen from the side, so
 * it's plain which piece goes where: each piece at its true size, turned as
 * it sits on the lamp and in its place there, spread just far enough apart
 * for a gap between them. One repeat of the lamp is drawn, as every other
 * one is the same. Flat pieces off a round lamp can't lie edge to edge, so
 * the places are the lamp's surface rolled out (across: the way round it;
 * down: the way along its profile) and only the places move, never the
 * outlines. No DOM access, so it runs under Node.
 */

import { dot, sub } from './shape.js';
import { hexOf } from './tint.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const f2 = (v) => (Math.round(v * 100) / 100).toString();
const TAU = Math.PI * 2;
// An angle as -π..π.
const turn = (a) => Math.atan2(Math.sin(a), Math.cos(a));
// Between pieces, and between two sides of the lamp, on the sheet (mm).
const GAP = 4, APART = 16;

// How far x, y is inside polygon P (negative outside).
function depth(P, x, y) {
  let d = Infinity, inside = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    const [ax, ay] = P[j], [bx, by] = P[i];
    if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
    const s = l ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l)) : 0;
    d = Math.min(d, Math.hypot(x - ax - s * dx, y - ay - s * dy));
  }
  return inside ? d : -d;
}

const boxOf = (P) => {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of P) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return { x0, x1, y0, y1 };
};

/**
 * The deepest point inside polygon P (the centre of the largest circle
 * that fits in it) and that circle's radius: where a label stays inside,
 * however concave the piece. A grid over the piece, then finer grids round
 * the best point so far.
 */
export function insideLabel(P) {
  let { x0, x1, y0, y1 } = boxOf(P);
  let best = [(x0 + x1) / 2, (y0 + y1) / 2], bd = depth(P, ...best);
  for (let round = 0; round < 5; round++) {
    const k = 16, sx = (x1 - x0) / k, sy = (y1 - y0) / k;
    for (let i = 0; i <= k; i++) for (let j = 0; j <= k; j++) {
      const x = x0 + i * sx, y = y0 + j * sy, d = depth(P, x, y);
      if (d > bd) { bd = d; best = [x, y]; }
    }
    x0 = best[0] - 2 * sx; x1 = best[0] + 2 * sx; y0 = best[1] - 2 * sy; y1 = best[1] + 2 * sy;
  }
  return { x: best[0], y: best[1], r: Math.max(0, bd) };
}

// The name of a piece (and a smaller line under it) at its deepest point,
// sized to fit the circle there. A sliver with no room for a readable name
// has it just below. w, h: the size of the text (about 0.7 em a character).
function labelOf(poly, name, sub) {
  const at = insideLabel(poly), cw = 0.7 * Math.max(name.length, sub.length * 0.6), lines = sub ? 1.6 : 0.8;
  const fs = Math.min(6, (2 * at.r) / Math.hypot(cw, lines));
  if (fs >= 1.4) return { name, sub, x: at.x, y: at.y, fs, w: cw * fs, h: lines * fs, below: false };
  const b = boxOf(poly), all = [name, sub].filter(Boolean).join(' ');
  return { name: all, sub: '', x: (b.x0 + b.x1) / 2, y: b.y0 - 2.2, fs: 2.4, w: 0.6 * 2.4 * all.length, h: 2.2, below: true };
}

// Of polygon A moved by m: the shortest way from it to B where they're
// nearer than gap ([dx, dy], and its length d), or null. Overlapping: d is
// 0 and there's no way to tell which way is out.
function tooNear(A, a, m, B, b, gap) {
  if (a.x1 + m[0] + gap <= b.x0 || b.x1 + gap <= a.x0 + m[0] || a.y1 + m[1] + gap <= b.y0 || b.y1 + gap <= a.y0 + m[1]) return null;
  let best = gap, v = null;
  // Corners of P (moved by s) against the edges of Q near its box.
  const scan = (P, s, Q, q, sign) => {
    for (const [px, py] of P) {
      const x = px + s[0], y = py + s[1];
      if (x < q.x0 - best || x > q.x1 + best || y < q.y0 - best || y > q.y1 + best) continue;
      let inside = false;
      for (let i = 0, j = Q.length - 1; i < Q.length; j = i++) {
        const [ax, ay] = Q[j], [bx, by] = Q[i];
        if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
        const ex = bx - ax, ey = by - ay, l = ex * ex + ey * ey;
        const t = l ? Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / l)) : 0;
        const dx = ax + t * ex - x, dy = ay + t * ey - y, d = Math.hypot(dx, dy);
        if (d < best) { best = d; v = [dx * sign, dy * sign]; }
      }
      if (inside) return true;
    }
    return false;
  };
  if (scan(A, m, B, b, 1) || scan(B, [-m[0], -m[1]], A, a, -1) || crosses(A, m, B)) return { d: 0, v: null };
  return v && best < gap - 1e-6 ? { d: best, v } : null;
}
// Whether any edge of A (moved by m) crosses one of B: two thin pieces can
// cross without a corner of either inside the other.
function crosses(A, m, B) {
  const side = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const M = A.map((p) => [p[0] + m[0], p[1] + m[1]]), b = boxOf(B);
  for (let i = 0, j = M.length - 1; i < M.length; j = i++) {
    const p = M[j], q = M[i];
    if (Math.max(p[0], q[0]) < b.x0 || Math.min(p[0], q[0]) > b.x1 || Math.max(p[1], q[1]) < b.y0 || Math.min(p[1], q[1]) > b.y1) continue;
    for (let k = 0, l = B.length - 1; k < B.length; l = k++) {
      if (side(p, q, B[l]) * side(p, q, B[k]) < 0 && side(B[l], B[k], p) * side(B[l], B[k], q) < 0) return true;
    }
  }
  return false;
}

// Moves the items (each with shapes and a place, at) apart until every two
// are at least gap apart: each pair too near is pushed apart along the
// shortest way between them, all at once, so a mirrored lamp stays
// mirrored; every so often all the places spread a little from the middle,
// which gets out what pushing can't (a piece in another's hollow).
function spread(items, gap) {
  for (const it of items) it.boxes = it.shapes.map(boxOf);
  const mid = [0, 1].map((k) => items.reduce((t, i) => t + i.at[k], 0) / items.length);
  for (let round = 0; round < 400; round++) {
    const push = items.map(() => [0, 0]);
    let clash = false;
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j], m = [a.at[0] - b.at[0], a.at[1] - b.at[1]];
      for (let s = 0; s < a.shapes.length; s++) for (let t = 0; t < b.shapes.length; t++) {
        const n = tooNear(a.shapes[s], a.boxes[s], m, b.shapes[t], b.boxes[t], gap);
        if (!n) continue;
        clash = true;
        let [vx, vy] = n.v && n.d > 1e-3 ? n.v : [-m[0], -m[1]], l = Math.hypot(vx, vy);
        if (l < 1e-6) { vx = 0; vy = -1; l = 1; }
        const by = (0.55 * (gap - n.d) + 0.02) / l;
        push[i][0] -= vx * by; push[i][1] -= vy * by;
        push[j][0] += vx * by; push[j][1] += vy * by;
      }
    }
    if (!clash) return;
    const grow = round % 10 === 9 ? 1.02 + round / 4000 : 1;
    items.forEach((it, i) => { for (const k of [0, 1]) it.at[k] = mid[k] + (it.at[k] + push[i][k] - mid[k]) * grow; });
  }
}

/**
 * Where each piece goes: a list of sides of the lamp, each a list of items
 * { piece, group, count, poly (its cut outline, turned), at (where poly's
 * origin goes), label, cut (false: too small to cut) }, y up. One item for
 * each shape of piece at each height, with how many there are at that
 * height. Repeats wider than about a third of the lamp are drawn as more
 * than one side, left to right, since a side view shows no more.
 */
export function layoutSides(pattern, shape, text) {
  const P = pattern.pieces;
  const places = [];
  pattern.groups.forEach((g, gi) => {
    const by = [...g.members].sort((a, b) => P[b].y - P[a].y);
    let c = null;
    for (const m of by) {
      if (!c || c.y - P[m].y > 0.5) { c = { gi, y: P[m].y, members: [] }; places.push(c); }
      c.members.push(m);
    }
  });
  if (!places.length) return [];
  // The side facing us: where the nearest copy of every piece is closest.
  let front = 0, least = Infinity;
  for (let k = 0; k < 360; k++) {
    const a = (k / 360) * TAU;
    let cost = 0;
    for (const c of places) { let b = Infinity; for (const m of c.members) b = Math.min(b, Math.abs(turn(P[m].th - a))); cost += b * b; if (cost >= least) break; }
    if (cost < least - 1e-6) { least = cost; front = a; }
  }
  // How far down the profile a point of the lamp is.
  const T = Array.from({ length: 241 }, (_, k) => [shape.rAt(k / 240), shape.yAt(k / 240), (shape.L * k) / 240]);
  const down = (r, y) => { let d = Infinity, s = 0; for (const q of T) { const e = (q[0] - r) ** 2 + (q[1] - y) ** 2; if (e < d) { d = e; s = q[2]; } } return s; };

  const items = places.map((c) => {
    const m = c.members.reduce((a, b) => (Math.abs(turn(P[b].th - front)) < Math.abs(turn(P[a].th - front)) - 1e-6 ? b : a));
    return { piece: P[m], group: pattern.groups[c.gi], count: c.members.length, round: turn(P[m].th - front) };
  });
  const lo = Math.min(...items.map((i) => i.round)), hi = Math.max(...items.map((i) => i.round));
  const n = Math.max(1, Math.ceil((hi - lo) / (TAU / 3.5)));
  const sides = Array.from({ length: n }, () => []);
  // (Seen from outside, the angle round the lamp grows to the left.)
  for (const it of items) sides[n - 1 - Math.min(n - 1, Math.floor(((it.round - lo) / (hi - lo || 1)) * n))].push(it);
  return sides.filter((s) => s.length).map((list) => {
    const rs = list.map((i) => i.round), mid = front + (Math.min(...rs) + Math.max(...rs)) / 2;
    for (const it of list) place(it, mid);
    spread(list, GAP);
    return list;
  });

  function place(it, mid) {
    const { c, e1, e2, n: nn } = it.piece.frame, src = it.piece.ref;
    // A piece over the lamp's axis (a cap) goes at the top or bottom end.
    let cap = null;
    if (Math.abs(nn[1]) > 0.2) {
      const q = sub([0, c[1] + (nn[0] * c[0] + nn[2] * c[2]) / nn[1], 0], c);
      if (depth(src, dot(q, e1), dot(q, e2)) > 0) cap = c[1] > (shape.minY + shape.maxY) / 2 ? 1 : -1;
    }
    // Its corners on the rolled-out lamp, and the turn that brings the flat
    // piece nearest to them.
    const to = src.map(([x, y]) => {
      const p = [0, 1, 2].map((k) => c[k] + e1[k] * x + e2[k] * y), r = Math.hypot(p[0], p[2]);
      return [-turn(Math.atan2(p[2], p[0]) - mid) * r, -down(r, p[1])];
    });
    const mean = (Q, k) => Q.reduce((t, q) => t + q[k], 0) / Q.length;
    const mt = [mean(to, 0), mean(to, 1)], ms = [mean(src, 0), mean(src, 1)];
    let co = 0, si = 0;
    src.forEach((q, i) => {
      const ax = q[0] - ms[0], ay = q[1] - ms[1], bx = to[i][0] - mt[0], by = to[i][1] - mt[1];
      co += ax * bx + ay * by; si += ax * by - ay * bx;
    });
    const a = cap ? 0 : Math.atan2(si, co), cs = Math.cos(a), sn = Math.sin(a);
    const rot = (Q) => Q.map(([x, y]) => [(x - ms[0]) * cs - (y - ms[1]) * sn, (x - ms[0]) * sn + (y - ms[1]) * cs]);
    it.cut = !!it.piece.cut;
    it.poly = rot(it.piece.cut || src);
    if (cap) { const b = boxOf(it.poly); it.at = [0, cap > 0 ? GAP - b.y0 : -shape.L - GAP - b.y1]; } else it.at = mt;
    const g = it.group;
    it.label = labelOf(it.poly, String(g.label), [it.count > 1 ? text.count(it.count) : '', g.tint && text.tint ? text.tint(g.tint) : ''].filter(Boolean).join(' · '));
    const { x, y, w, h, below } = it.label;
    it.shapes = below ? [it.poly, [[x - w / 2, y - h / 2], [x + w / 2, y - h / 2], [x + w / 2, y + h / 2], [x - w / 2, y + h / 2]]] : [it.poly];
  }
}

// The box round items where they are.
function around(items) {
  const b = items.flatMap((it) => it.shapes.map((s) => { const q = boxOf(s); return [[q.x0 + it.at[0], q.y0 + it.at[1]], [q.x1 + it.at[0], q.y1 + it.at[1]]]; })).flat();
  return boxOf(b);
}

// One block of items on a sheet: x, y (down) is its top left corner there.
const block = (items) => { const b = around(items); return { items, b, w: b.x1 - b.x0, h: b.y1 - b.y0, x: 0, y: 0 }; };

/**
 * The sides cut into pages of at most width by height, never through a
 * piece: what fits a page's window from the top left stays together as it
 * is, then the next window, and small blocks share a page.
 */
function paginate(sides, width, height) {
  const blocks = [];
  for (const side of sides) {
    let left = side;
    while (left.length) {
      const top = around(left).y1;
      const fits = left.filter((i) => around([i]).y0 >= top - height);
      let row = fits.length ? fits : [left.reduce((a, b) => (around([b]).y1 > around([a]).y1 ? b : a))];
      const taken = new Set(row);
      while (row.length) {
        const x0 = around(row).x0;
        let win = row.filter((i) => around([i]).x1 <= x0 + width);
        if (!win.length) win = [row.reduce((a, b) => (around([b]).x0 < around([a]).x0 ? b : a))];
        blocks.push(block(win));
        const w = new Set(win);
        row = row.filter((i) => !w.has(i));
      }
      left = left.filter((i) => !taken.has(i));
    }
  }
  // Blocks in order, in rows down each page.
  const pages = [];
  let page = null, y = 0, x = 0, rowH = 0;
  for (const b of blocks) {
    if (page && x + b.w <= width && y + Math.max(rowH, b.h) <= height) { b.x = x; b.y = y; } else {
      if (page && y + rowH + APART / 2 + b.h <= height) y += rowH + APART / 2; else { page = []; pages.push(page); y = 0; }
      x = 0; rowH = 0;
      b.x = 0; b.y = y;
    }
    page.push(b);
    x = b.x + b.w + APART / 2; rowH = Math.max(rowH, b.h);
  }
  return pages;
}

const M = 10, HEAD = 20, FOOT = 16;

/**
 * Standalone SVGs of the pattern at 1:1 in millimetres. Each piece is its
 * cut outline, seen from outside the lamp, with its name inside and its
 * edge lengths in mm. With page { width, height } (the room for pieces on a
 * page), a list of pages, the first an overview (not to scale) if there's
 * more than one; without, one sheet as large as it needs.
 * shape: from buildShape. text: { title, note, count(n), scale, page(i, n),
 * overview, tint(id) } already translated.
 */
export function sheetSVG(pattern, shape, text, page = null) {
  const sides = layoutSides(pattern, shape, text);
  const whole = () => {
    const blocks = sides.map(block), h = Math.max(0, ...blocks.map((b) => b.h));
    let x = 0;
    for (const b of blocks) { b.x = x; b.y = (h - b.h) / 2; x += b.w + APART; }
    return { blocks, w: Math.max(0, x - APART), h };
  };
  if (!page) { const s = whole(); return [draw(s.blocks, Math.max(180, s.w), s.h, text.title)]; }
  const pages = paginate(sides, page.width, page.height);
  if (pages.length < 2) return [draw(pages[0] || [], page.width, page.height, text.title)];
  const n = pages.length + 1, s = whole(), k = Math.min(1, page.width / s.w, page.height / s.h);
  return [draw(s.blocks, page.width, page.height, `${text.title} · ${text.page(1, n)}`, k),
    ...pages.map((b, i) => draw(b, page.width, page.height, `${text.title} · ${text.page(i + 2, n)}`))];

  // k: an overview at that scale, outlines and names only.
  function draw(blocks, width, height, title, k = 0) {
    const W = width + 2 * M, H = height + HEAD + FOOT + 2 * M, out = [];
    out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${f2(W)}mm" height="${f2(H)}mm" viewBox="0 0 ${f2(W)} ${f2(H)}" font-family="sans-serif">`);
    out.push(`<rect width="${f2(W)}" height="${f2(H)}" fill="#fff"/>`);
    out.push(`<text x="${M}" y="${M + 5}" font-size="5">${esc(title)}</text>`);
    out.push(`<text x="${M}" y="${M + 11}" font-size="3" fill="#444">${esc(k ? text.overview : text.note)}</text>`);
    const used = Math.max(0, ...blocks.map((b) => b.x + b.w)) * (k || 1), z = k || 1;
    for (const b of blocks) for (const it of b.items) {
      const ox = M + (width - used) / 2 + (b.x - b.b.x0 + it.at[0]) * z, oy = M + HEAD + (b.y + b.b.y1 - it.at[1]) * z;
      piece(out, it, ([x, y]) => [ox + x * z, oy - y * z], k);
    }
    if (!k) {
      const sy = H - M - 4;
      out.push(`<path d="M${M} ${f2(sy)}h50M${M} ${f2(sy - 2)}v4M${M + 50} ${f2(sy - 2)}v4" stroke="#000" stroke-width="0.35" fill="none"/>`);
      out.push(`<text x="${M + 54}" y="${f2(sy + 1)}" font-size="3">${esc(text.scale)}</text>`);
    }
    out.push('</svg>');
    return out.join('\n');
  }
}

function piece(out, it, P, k) {
  const { poly, label: L } = it, z = k || 1, tint = it.group.tint;
  const fill = tint ? `fill="${hexOf(tint)}" fill-opacity="0.45"` : 'fill="none"';
  // Dashed: too small to have a cut line, so nothing to cut.
  const line = it.cut ? `${fill} stroke="#000" stroke-width="${k ? 0.2 : 0.35}"` : 'fill="none" stroke="#888" stroke-width="0.25" stroke-dasharray="1.2 0.8"';
  out.push(`<polygon points="${poly.map((q) => P(q).map(f2).join(',')).join(' ')}" ${line}/>`);
  const [lx, ly] = P([L.x, L.y]);
  if (k) {
    // (Just the name, as large as the piece has room for.)
    const name = String(it.group.label), fs = L.below ? L.fs * z : Math.min(6, (2 * insideLabel(poly).r * z) / Math.hypot(0.7 * name.length, 0.8));
    out.push(`<text x="${f2(lx)}" y="${f2(ly + fs * 0.36)}" font-size="${f2(fs)}" text-anchor="middle">${esc(name)}</text>`);
    return;
  }
  const top = ly + L.fs * (L.sub ? -0.08 : 0.36);
  out.push(`<text x="${f2(lx)}" y="${f2(top)}" font-size="${f2(L.fs)}" text-anchor="middle">${esc(L.name)}</text>`);
  if (L.sub) out.push(`<text x="${f2(lx)}" y="${f2(top + L.fs * 0.75)}" font-size="${f2(L.fs * 0.6)}" text-anchor="middle" fill="#222">${esc(L.sub)}</text>`);
  if (!it.cut) return;
  // Edge lengths, just inside each edge long enough to hold one.
  const turnOf = poly.reduce((t, q, i) => { const r = poly[(i + 1) % poly.length]; return t + q[0] * r[1] - r[0] * q[1]; }, 0) > 0 ? 1 : -1;
  poly.forEach((q, i) => {
    const r = poly[(i + 1) % poly.length], l = Math.hypot(r[0] - q[0], r[1] - q[1]);
    if (l < 14) return;
    const ux = (r[0] - q[0]) / l, uy = (r[1] - q[1]) / l, nx = -uy * turnOf, ny = ux * turnOf;
    // The nearest place to the middle of the edge where the number is
    // inside the piece all along and off the name; else it's left out.
    const spot = [0, 1, -1, 2, -2, 3, -3].map((j) => l / 2 + (j * (l - 9)) / 6)
      .map((s) => [q[0] + ux * s + nx * 2.2, q[1] + uy * s + ny * 2.2])
      .find(([x, y]) => [-3, -1.5, 0, 1.5, 3].every((e) => depth(poly, x + ux * e, y + uy * e) > 1.3
        && (Math.abs(x + ux * e - L.x) > L.w / 2 + 1 || Math.abs(y + uy * e - L.y) > L.h / 2 + 1)));
    if (!spot) return;
    const [tx, ty] = P(spot);
    let deg = (-Math.atan2(uy, ux) * 180) / Math.PI;
    if (deg > 90) deg -= 180; else if (deg < -90) deg += 180;
    out.push(`<text x="${f2(tx)}" y="${f2(ty)}" font-size="2.2" text-anchor="middle" dominant-baseline="middle" fill="#444" transform="rotate(${f2(deg)} ${f2(tx)} ${f2(ty)})">${(Math.round(l * 10) / 10).toFixed(1)}</text>`);
  });
}

/**
 * Breaks text into lines at most width wide, at spaces (or inside a word
 * too long for a line), keeping its own line breaks. measure(s): how wide
 * s is.
 */
export function wrapText(text, width, measure) {
  const out = [];
  for (const para of String(text).split(/\r?\n/)) {
    let line = '';
    for (let word of para.split(/\s+/).filter(Boolean)) {
      if (line && measure(`${line} ${word}`) <= width) { line += ` ${word}`; continue; }
      if (line) out.push(line);
      while (measure(word) > width && [...word].length > 1) {
        const ch = [...word];
        let n = ch.length - 1;
        while (n > 1 && measure(ch.slice(0, n).join('')) > width) n--;
        out.push(ch.slice(0, n).join(''));
        word = ch.slice(n).join('');
      }
      line = word;
    }
    out.push(line);
  }
  while (out.length && !out[out.length - 1]) out.pop();
  return out;
}

/**
 * A cover page as SVG, the size of the pattern's pages (page: the room for
 * pieces, as for sheetSVG): the title, who made it and when, the picture and
 * the description, each left out if empty. picture: { src (a data: URL), w, h } or null.
 * measure(text, size): how wide text is at a font size, both in mm. more:
 * what a description too long for the page ends with.
 */
export function coverSVG({ title, author, time, description, picture }, page, measure, more = '…') {
  const W = page.width + 2 * M, H = page.height + HEAD + FOOT + 2 * M, m = 14, w = W - 2 * m, out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${f2(W)}mm" height="${f2(H)}mm" viewBox="0 0 ${f2(W)} ${f2(H)}" font-family="sans-serif">`);
  out.push(`<rect width="${f2(W)}" height="${f2(H)}" fill="#fff"/>`);
  const lines = (text, size, gap, max, fill = '#000') => {
    let L = wrapText(text, w, (s) => measure(s, size));
    if (L.length > max) {
      L = L.slice(0, Math.max(1, max));
      let last = L[L.length - 1];
      while (last && measure(last + more, size) > w) last = last.slice(0, -1);
      L[L.length - 1] = last.trimEnd() + more;
    }
    for (const s of L) { y += gap; if (s) out.push(`<text x="${m}" y="${f2(y)}" font-size="${size}" fill="${fill}">${esc(s)}</text>`); }
  };
  let y = m;
  if (title) lines(title, 11, 12, 3);
  const by = [author, time].filter(Boolean).join(' · ');
  if (by) { y += 2; lines(by, 4.5, 6, 2, '#444'); }
  if (y > m) y += 8;
  const size = 4, gap = 6, text = description ? wrapText(description, w, (s) => measure(s, size)) : [];
  if (picture) {
    // As large as the width allows, leaving room for the description (up to
    // a third of the page).
    const room = H - m - y - (text.length ? Math.min(text.length * gap + 8, H / 3) : 0);
    const k = Math.min(w / picture.w, room / picture.h), pw = picture.w * k, ph = picture.h * k;
    out.push(`<image x="${f2((W - pw) / 2)}" y="${f2(y)}" width="${f2(pw)}" height="${f2(ph)}" href="${esc(picture.src)}"/>`);
    y += ph + 6;
  }
  if (text.length) lines(description, size, gap, Math.floor((H - m - y) / gap));
  out.push('</svg>');
  return out.join('\n');
}
