// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Flat cutting pattern from the panel mesh.
//
// Each panel is laid flat in its own plane, seen from outside the lamp. The
// mesh is the reference surface (one face of the glass, or its middle). At
// every edge shared with another panel the glass is cut back so that:
//   - neighbours leave the chosen gap between them (for lead or foil), and
//   - thick glass doesn't collide where panels meet at an angle.
// For a fold of angle a between the two panels, measured between their
// normals, the cut moves in by
//   gap / 2 / cos(a / 2)                    always, plus
//   thickness * tan(a / 2)                  if the glass lies on the side the fold closes towards
//   thickness / 2 * tan(a / 2)              if the reference is the middle of the glass.
// Edges on the top opening or bottom rim are not cut back.
//
// No DOM access, so it runs under Node.

import { cross, dot, sub, norm, len } from './shape.js';
import { faceNeighbours } from './mesh.js';

export const WARN = { corner: 'corner', sharp: 'sharp', small: 'small', flat: 'flat' };

export function insetFor(angle, convex, glass) {
  const { thickness: t, gap: g, ref } = glass;
  const half = angle / 2;
  let extra = 0;
  if (ref === 'middle') extra = (t / 2) * Math.tan(half);
  else if ((ref === 'outer') === convex) extra = t * Math.tan(half);
  return g / 2 / Math.cos(half) + extra;
}

// Offsets every edge of a counter-clockwise polygon inwards by d[i].
// Returns null if the polygon turns inside out.
export function offsetPolygon(poly, d) {
  const n = poly.length;
  const lines = poly.map((p, i) => {
    const q = poly[(i + 1) % n];
    const dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy) || 1;
    const ux = dx / l, uy = dy / l;
    return { p: [p[0] - uy * d[i], p[1] + ux * d[i]], u: [ux, uy] };
  });
  const out = [];
  for (let i = 0; i < n; i++) {
    const A = lines[(i + n - 1) % n], B = lines[i];
    const den = A.u[0] * B.u[1] - A.u[1] * B.u[0];
    // Nearly straight on: the two offset lines would meet far away, so the
    // corner takes the middle of the two offsets instead.
    if (Math.abs(den) < 0.05) {
      const j = (i + n - 1) % n;
      out.push([poly[i][0] - (B.u[1] * d[i] + A.u[1] * d[j]) / 2, poly[i][1] + (B.u[0] * d[i] + A.u[0] * d[j]) / 2]);
      continue;
    }
    const s = ((B.p[0] - A.p[0]) * B.u[1] - (B.p[1] - A.p[1]) * B.u[0]) / den;
    out.push([A.p[0] + A.u[0] * s, A.p[1] + A.u[1] * s]);
  }
  for (let i = 0; i < n; i++) {
    const p = out[i], q = out[(i + 1) % n];
    const dx = q[0] - p[0], dy = q[1] - p[1];
    if (dx * lines[i].u[0] + dy * lines[i].u[1] <= 1e-6) return null;
  }
  return out;
}

const area2 = (poly) => poly.reduce((a, p, i) => { const q = poly[(i + 1) % poly.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;

// Interior angles (degrees) of a counter-clockwise polygon.
export function angles(poly) {
  const n = poly.length;
  return poly.map((p, i) => {
    const a = poly[(i + n - 1) % n], b = poly[(i + 1) % n];
    const ux = a[0] - p[0], uy = a[1] - p[1], vx = b[0] - p[0], vy = b[1] - p[1];
    const ang = Math.atan2(vx * uy - vy * ux, ux * vx + uy * vy);
    return (((ang * 180) / Math.PI) + 360) % 360;
  });
}

function signature(poly) {
  const a = angles(poly);
  return poly.map((p, i) => { const q = poly[(i + 1) % poly.length]; return [Math.hypot(q[0] - p[0], q[1] - p[1]), a[i]]; });
}

function same(s1, s2, tolLen = 0.3, tolAng = 0.6) {
  const n = s1.length;
  if (n !== s2.length) return false;
  for (let shift = 0; shift < n; shift++) {
    let ok = true;
    for (let i = 0; i < n && ok; i++) {
      const a = s1[i], b = s2[(i + shift) % n];
      ok = Math.abs(a[0] - b[0]) < tolLen && Math.abs(a[1] - b[1]) < tolAng;
    }
    if (ok) return true;
  }
  return false;
}

export function groupLabel(i) {
  let s = '';
  i += 1;
  while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); }
  return s;
}

/**
 * mesh: from buildMesh (mesh.js). glass: { thickness, gap, ref: 'inner' | 'outer' | 'middle' }.
 * Returns pieces (one per panel, same order as mesh.faces), groups of identical
 * pieces, and totals.
 */
export function buildPattern(mesh, glass) {
  const V = mesh.verts;
  const vx = (i) => [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]];
  const nb = faceNeighbours(mesh);
  const pieces = mesh.faces.map((f, fi) => {
    const n = f.n, c = f.c;
    const pts = f.v.map(vx);
    let best = 0, e1 = [1, 0, 0];
    pts.forEach((p, i) => {
      const d = sub(pts[(i + 1) % pts.length], p), l = len(d);
      if (l > best) { best = l; e1 = d; }
    });
    e1 = norm(sub(e1, n.map((x) => x * dot(e1, n))));
    const e2 = cross(n, e1);
    const ref = pts.map((p) => { const d = sub(p, c); return [dot(d, e1), dot(d, e2)]; });
    const insets = f.v.map((a, i) => {
      const g = nb[fi][i];
      if (g < 0) return 0;
      const o = mesh.faces[g];
      const ang = Math.acos(Math.max(-1, Math.min(1, dot(n, o.n))));
      const mid = pts[i].map((x, k) => (x + pts[(i + 1) % pts.length][k]) / 2);
      const convex = dot(n, sub(o.c, mid)) < 0;
      return insetFor(ang, convex, glass);
    });
    const cut = offsetPolygon(ref, insets);
    const warn = [];
    const ang = angles(cut || ref);
    // A corner a few degrees past straight still cuts as one gentle curve.
    if (ang.some((a) => a > 190)) warn.push(WARN.corner);
    if (ang.some((a) => a < 25)) warn.push(WARN.sharp);
    const area = cut ? area2(cut) : 0;
    if (!cut || area < 100) warn.push(WARN.small);
    if (f.dev > 0.5) warn.push(WARN.flat);
    let lead = 0;
    pts.forEach((p, i) => { if (nb[fi][i] >= 0) lead += len(sub(pts[(i + 1) % pts.length], p)); });
    const cy = c[1], th = Math.atan2(c[2], c[0]);
    return { face: fi, ref, cut, area, warn, lead: lead / 2, drawn: f.kind >= 0, y: cy, th, frame: { c, e1, e2, n }, sig: signature(cut || ref) };
  });

  // Identical pieces (same edge lengths and angles in the same order) are cut from one template.
  const groups = [];
  const ry = (i) => Math.round(pieces[i].y * 10);
  const order = pieces.map((p, i) => i).sort((a, b) => ry(b) - ry(a) || ((pieces[a].th + 7) % 7) - ((pieces[b].th + 7) % 7));
  for (const i of order) {
    const p = pieces[i];
    let g = groups.find((G) => same(G.sig, p.sig));
    if (!g) { g = { sig: p.sig, members: [] }; groups.push(g); }
    g.members.push(i);
  }
  groups.forEach((g, gi) => {
    g.label = groupLabel(gi);
    g.members.forEach((m, k) => { pieces[m].group = gi; pieces[m].label = `${g.label}${g.members.length > 1 ? k + 1 : ''}`; });
    delete g.sig;
  });
  for (const p of pieces) delete p.sig;

  const totals = {
    pieces: pieces.length,
    shapes: groups.length,
    area: pieces.reduce((a, p) => a + p.area, 0),
    lead: pieces.reduce((a, p) => a + p.lead, 0),
    flat: mesh.maxDev ?? Math.max(0, ...mesh.faces.map((f) => f.dev)),
    warnings: pieces.filter((p) => p.warn.length).length,
  };
  return { pieces, groups, totals };
}

// Packs one template per group into rows on sheets `width` mm wide and at
// most `pageHeight` mm tall (Infinity: one long sheet).
export function layoutSheet(pattern, width = 180, pageHeight = Infinity, gap = 8) {
  const items = pattern.groups.map((g, gi) => {
    const p = pattern.pieces[g.members[0]];
    const all = [...p.ref, ...(p.cut || [])];
    const minX = Math.min(...all.map((q) => q[0])), maxX = Math.max(...all.map((q) => q[0]));
    const minY = Math.min(...all.map((q) => q[1])), maxY = Math.max(...all.map((q) => q[1]));
    return { gi, piece: p, minX, maxY, w: maxX - minX, h: maxY - minY };
  });
  items.sort((a, b) => b.h - a.h || a.gi - b.gi);
  const pages = [[]];
  let x = 0, y = 0, rowH = 0;
  for (const it of items) {
    if (x > 0 && x + it.w > width) { x = 0; y += rowH + gap; rowH = 0; }
    if (y > 0 && y + it.h > pageHeight) { pages.push([]); x = 0; y = 0; rowH = 0; }
    it.x = x - it.minX; it.y = y + it.maxY;
    x += it.w + gap; rowH = Math.max(rowH, it.h);
    pages[pages.length - 1].push(it);
  }
  return pages.map((list) => ({
    items: list,
    width: Math.max(width, ...list.map((i) => i.w)),
    height: Math.max(0, ...list.map((i) => i.y - i.piece.ref.reduce((m, q) => Math.min(m, q[1]), Infinity))),
  }));
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const f2 = (v) => (Math.round(v * 100) / 100).toString();

/**
 * Standalone SVGs of the pattern at 1:1 in millimetres, one per page. Pieces
 * are shown from outside the lamp: dashed is the reference outline (middle
 * of the lead line), solid is the cut line, with cut edge lengths in mm.
 * text: { title, note, count(n), scale, page(i, n) } already translated.
 */
export function sheetSVG(pattern, text, { width = 180, pageHeight = Infinity } = {}) {
  const pages = layoutSheet(pattern, width, pageHeight);
  return pages.map((L, pi) => {
    const m = 10, head = 20, foot = 16;
    const W = L.width + 2 * m, H = L.height + head + foot + 2 * m;
    const out = [];
    out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${f2(W)}mm" height="${f2(H)}mm" viewBox="0 0 ${f2(W)} ${f2(H)}" font-family="sans-serif">`);
    out.push(`<rect width="${f2(W)}" height="${f2(H)}" fill="#fff"/>`);
    const title = pages.length > 1 ? `${text.title} · ${text.page(pi + 1, pages.length)}` : text.title;
    out.push(`<text x="${m}" y="${m + 5}" font-size="5">${esc(title)}</text>`);
    out.push(`<text x="${m}" y="${m + 11}" font-size="3" fill="#444">${esc(text.note)}</text>`);
    const P = (q, it) => [m + it.x + q[0], m + head + (it.y - q[1])];
    const pts = (poly, it) => poly.map((q) => P(q, it).map(f2).join(',')).join(' ');
    for (const it of L.items) {
      const p = it.piece, g = pattern.groups[it.gi];
      out.push(`<polygon points="${pts(p.ref, it)}" fill="none" stroke="#888" stroke-width="0.25" stroke-dasharray="1.2 0.8"/>`);
      if (p.cut) out.push(`<polygon points="${pts(p.cut, it)}" fill="none" stroke="#000" stroke-width="0.35"/>`);
      const poly = p.cut || p.ref;
      const cx = poly.reduce((a, q) => a + q[0], 0) / poly.length, cy = poly.reduce((a, q) => a + q[1], 0) / poly.length;
      const fs = Math.max(2, Math.min(6, Math.sqrt(Math.abs(p.area || 0)) / 5));
      const [lx, ly] = P([cx, cy], it);
      out.push(`<text x="${f2(lx)}" y="${f2(ly)}" font-size="${f2(fs)}" text-anchor="middle">${esc(g.label)}</text>`);
      if (g.members.length > 1) out.push(`<text x="${f2(lx)}" y="${f2(ly + fs * 0.9)}" font-size="${f2(fs * 0.6)}" text-anchor="middle" fill="#444">${esc(text.count(g.members.length))}</text>`);
      if (!p.cut) continue;
      p.cut.forEach((q, i) => {
        const r = p.cut[(i + 1) % p.cut.length];
        const l = Math.hypot(r[0] - q[0], r[1] - q[1]);
        if (l < 14) return;
        const nx = -(r[1] - q[1]) / l, ny = (r[0] - q[0]) / l;
        const [tx, ty] = P([(q[0] + r[0]) / 2 + nx * 2.4, (q[1] + r[1]) / 2 + ny * 2.4], it);
        let deg = (-Math.atan2(r[1] - q[1], r[0] - q[0]) * 180) / Math.PI;
        if (deg > 90) deg -= 180; else if (deg < -90) deg += 180;
        out.push(`<text x="${f2(tx)}" y="${f2(ty)}" font-size="2.2" text-anchor="middle" dominant-baseline="middle" fill="#444" transform="rotate(${f2(deg)} ${f2(tx)} ${f2(ty)})">${(Math.round(l * 10) / 10).toFixed(1)}</text>`);
      });
    }
    const sy = H - m - 4;
    out.push(`<path d="M${m} ${sy}h50M${m} ${sy - 2}v4M${m + 50} ${sy - 2}v4" stroke="#000" stroke-width="0.35" fill="none"/>`);
    out.push(`<text x="${m + 54}" y="${sy + 1}" font-size="3">${esc(text.scale)}</text>`);
    out.push('</svg>');
    return out.join('\n');
  });
}
