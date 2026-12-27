// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// The 3D view: flat polygons drawn back to front on a 2D canvas, an orbiting
// camera, and picking points on the shape under the pointer. Draws only when
// something changed.

import { TAU, sub, dot, cross, norm, add, mul } from './shape.js';
import { hexOf } from './tint.js';
import { createRender, buildScene, surfaceData } from './render.js';

export function createView(canvas) {
  const ctx = canvas.getContext('2d');
  const cam = { yaw: 0.6, pitch: 0.35, dist: 900, target: [0, 100, 0], pan: [0, 0, 0] };
  let shape = null, surf = null, mesh = null;
  let overlays = [], labels = null, selected = -1, focusMark = false, colors = {};
  // Bare: the shape's own surface, finely and strongly shaded, with the lead
  // lines drawn on it as wires (for sculpting, where pieces would hide the
  // bumps being made).
  let bare = false, wires = null, areas = null, surfOf = null, tintOf = null, linesOf = null;
  // Ghost: the bare surface, faint, over the pieces, so the shape being
  // drawn on shows where flat glass can't follow it.
  let ghost = true, ghostCells = null;
  // Which of it is glass (a test of th, t); the rest is a gap, only hinted at.
  let glassAt = null;
  // How the pieces fit (Panels): seams to mark; the glass is plain then.
  let fitted = null;
  // Render: the finished lamp drawn with WebGL on a canvas behind this one
  // (made when first wanted), this one then showing only what's drawn over it.
  let render = null, gl = null, glCanvas = null, sceneOf = null, sceneJig = null;
  // The piece holder, shown under the glass: triangles, or null.
  let jig = null;
  // A selection box being dragged, in client coordinates.
  let band = null;
  let frame = 0, W = 1, H = 1, dpr = 1;
  let inset = [0, 0];
  // The middle of the part of the view that isn't covered.
  const CX = () => { const l = inset[0] * dpr, r = inset[1] * dpr; return l + r < W * 0.6 ? (W + l - r) / 2 : W / 2; };

  const readColors = () => {
    const cs = getComputedStyle(canvas);
    const v = (n) => cs.getPropertyValue(n).trim();
    colors = {
      glass: v('--lp-glass'), back: v('--lp-back'), stamp: v('--lp-stamp'), lead: v('--lp-lead'),
      warn: v('--danger'), sel: v('--tool'), line: v('--lp-wire'), wire: v('--lp-edge'), text: v('--text'), bg: v('--lp-bg'), gap: v('--lp-gap'), ghost: v('--lp-ghost'),
    };
  };

  function basis() {
    // The view looks at the lamp's middle, moved by however far it's panned.
    const target = add(cam.target, cam.pan);
    const cp = Math.cos(cam.pitch), eye = add(target, [Math.sin(cam.yaw) * cp * cam.dist, Math.sin(cam.pitch) * cam.dist, Math.cos(cam.yaw) * cp * cam.dist]);
    const f = norm(sub(target, eye));
    const r = norm(cross(f, [0, 1, 0]));
    const u = cross(r, f);
    return { eye, f, r, u, focal: (0.5 * H) / Math.tan((35 * Math.PI) / 360) };
  }
  let B = null;
  const project = (p) => {
    const v = sub(p, B.eye), z = dot(v, B.f);
    return [CX() + (dot(v, B.r) * B.focal) / z, H / 2 - (dot(v, B.u) * B.focal) / z, z];
  };

  // A coarse depth map of what's drawn (the pieces, or the bare shape),
  // nearest depth per cell of 4 CSS px, redone only when the view or the
  // pieces change. It tells what's hidden behind the lamp: a node there
  // isn't drawn or picked, and a piece there isn't drawn, so nothing far
  // can be painted over something near (polygons drawn back to front go
  // wrong where big ones overlap, or the inside shows through).
  // (Two are kept: of the pieces, and of the bare shape.)
  const zmaps = [null, null];
  function depthMap(onShape = false) {
    const key = `${cam.yaw},${cam.pitch},${cam.dist},${cam.pan},${W},${H},${inset},${bare},${dpr}`;
    const src = mesh && !bare && !onShape ? mesh : surf, slot = Number(src === surf), kept = zmaps[slot];
    if (kept && kept.key === key && kept.src === src) return kept;
    B = basis();
    const s = 4 * dpr, gw = Math.ceil(W / s), gh = Math.ceil(H / s), z = new Float32Array(gw * gh).fill(Infinity);
    // And which piece is nearest in each cell: the pieces that show at all.
    const id = new Int32Array(gw * gh).fill(-1);
    const tris = [];
    let P;
    if (src === mesh) {
      const V = mesh.verts;
      P = [];
      for (let k = 0; k < V.length; k += 3) P.push(project([V[k], V[k + 1], V[k + 2]]));
      mesh.faces.forEach((f, fi) => { for (let k = 1; k + 1 < f.v.length; k++) tris.push([f.v[0], f.v[k], f.v[k + 1], fi]); });
    } else if (surf) {
      P = surf.P.map((q) => project(q.p));
      tris.push(...surf.T);
    } else P = [];
    for (const [ia, ib, ic, fi = -1] of tris) {
      const a = P[ia], b = P[ib], c = P[ic];
      if (a[2] <= 1 || b[2] <= 1 || c[2] <= 1) continue;
      const det = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (Math.abs(det) < 1e-9) continue;
      const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]) / s)), x1 = Math.min(gw - 1, Math.floor(Math.max(a[0], b[0], c[0]) / s));
      const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]) / s)), y1 = Math.min(gh - 1, Math.floor(Math.max(a[1], b[1], c[1]) / s));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const px = (x + 0.5) * s, py = (y + 0.5) * s;
        const u = ((px - a[0]) * (c[1] - a[1]) - (py - a[1]) * (c[0] - a[0])) / det;
        const v = ((b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0])) / det;
        if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
        const d = a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]), i = y * gw + x;
        if (d < z[i]) { z[i] = d; id[i] = fi; }
      }
    }
    const size = shape ? Math.max(shape.maxR, shape.maxY - shape.minY) : 300;
    const shown = new Set(id);
    return (zmaps[slot] = { src, key, s, gw, gh, z, shown, tol: 4 + 0.02 * size });
  }
  // Whether a projected point ([x, y, depth]) is in front of, or on, what's
  // drawn there (the map's cell and its neighbours, so a point on an edge
  // between near and far isn't lost).
  function seenAt(q) {
    const m = depthMap();
    const cx = Math.floor(q[0] / m.s), cy = Math.floor(q[1] / m.s);
    let near = Infinity;
    for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) {
      if (x < 0 || y < 0 || x >= m.gw || y >= m.gh) return true;
      near = Math.min(near, m.z[y * m.gw + x] === Infinity ? -Infinity : m.z[y * m.gw + x]);
    }
    return near === -Infinity || q[2] <= near + m.tol;
  }
  // (Or on the edge of an opening or fold: seen small, or at a slant, the
  // shade next to the point comes nearer by more than the slack.)
  const seen = (p) => { const q = project(p); return seenAt(q) || openAt(q, depthMap()); };

  // Display and picking mesh of the bare shape.
  function buildSurface() {
    const nu = 96, nv = 40, P = [], T = [];
    for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) P.push({ th: (i * TAU) / nu, t: j / nv, p: shape.point((i * TAU) / nu, j / nv) });
    const id = (i, j) => j * (nu + 1) + i;
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      T.push([id(i, j), id(i + 1, j), id(i + 1, j + 1)], [id(i, j), id(i + 1, j + 1), id(i, j + 1)]);
    }
    surf = { P, T, nu, nv };
    ghostCells = null;
  }

  // Which way round the surface's triangles go, seen from outside: 1 or -1.
  function outside() {
    if (!surf.out) {
      const [a, b, c] = surf.T[2 * surf.nu * (surf.nv >> 1)].map((k) => surf.P[k]);
      surf.out = dot(cross(sub(b.p, a.p), sub(c.p, a.p)), [a.p[0], 0, a.p[2]]) > 0 ? 1 : -1;
    }
    return surf.out;
  }
  function pick(sx, sy) {
    if (!surf) return null;
    B = basis();
    const d = norm(add(B.f, add(mul(B.r, (sx - CX()) / B.focal), mul(B.u, -(sy - H / 2) / B.focal))));
    let best = null;
    for (const tri of surf.T) {
      const [a, b, c] = tri.map((k) => surf.P[k]);
      const e1 = sub(b.p, a.p), e2 = sub(c.p, a.p), h = cross(d, e2), det = dot(e1, h);
      if (Math.abs(det) < 1e-9) continue;
      const s = sub(B.eye, a.p), u = dot(s, h) / det;
      if (u < 0 || u > 1) continue;
      const q = cross(s, e1), v = dot(d, q) / det;
      if (v < 0 || u + v > 1) continue;
      const t = dot(e2, q) / det;
      if (t > 0 && (!best || t < best.dist)) {
        const w = 1 - u - v;
        best = { dist: t, det, th: w * a.th + u * b.th + v * c.th, t: w * a.t + u * b.t + v * c.t };
      }
    }
    // Through an opening, the far wall's inside isn't a place to work on.
    if (!best || best.det * outside() < 0) return null;
    return { th: ((best.th % TAU) + TAU) % TAU, t: Math.min(1, Math.max(0, best.t)) };
  }

  // Each piece as a slab of glass: its cut outline on both faces of the glass
  // and the walls between them, over the full lead-line outline (the gap).
  function solidPolys() {
    const out = [], V = mesh.verts, { solids } = mesh;
    mesh.faces.forEach((f, i) => {
      const s = solids[i];
      const n = f.n, pts = f.v.map((k) => [V[k * 3], V[k * 3 + 1], V[k * 3 + 2]]);
      // The panel surface itself is watertight, so the lead behind the gaps sits there.
      const group = { i, face: f, c: pts.reduce((a, p) => add(a, mul(p, 1 / pts.length)), [0, 0, 0]) };
      // The lead outline in the plane of the glass's inner face, so the
      // amber shows the gap round the glass, not how far the shape curves
      // away from flat glass (the ghost shows that).
      const flat = s ? pts.map((p) => sub(p, mul(n, dot(sub(p, s.lo[0]), n)))) : pts;
      out.push({ ...group, part: 'gap', order: 0, pts: flat, n });
      if (!s) return;
      const k = s.lo.length;
      for (let e = 0; e < k; e++) {
        const a = s.lo[e], b = s.lo[(e + 1) % k];
        const wn = norm(cross(sub(b, a), n));
        out.push({ ...group, part: 'side', order: 1, pts: [a, b, s.hi[(e + 1) % k], s.hi[e]], n: wn });
      }
      out.push({ ...group, part: 'cap', order: 2, pts: s.hi, n });
      out.push({ ...group, part: 'cap', order: 2, pts: s.lo.slice().reverse(), n: mul(n, -1) });
    });
    return out;
  }

  function drawSolid(list, light) {
    // Pieces back to front; within a piece the gap, then the walls and the
    // face of the glass turned towards the camera.
    const faceZ = new Map();
    for (const o of list) if (o.part === 'gap') faceZ.set(o.i, o.z);
    list = list.filter((o) => o.part === 'gap' || o.front);
    // Pieces facing away first; then, of those facing the camera, every gap
    // before any glass: seen at a slant, the lead outline of a piece stands
    // a little proud of its neighbour's flat glass, and drawn after it, it
    // painted over the glass as a wide amber wedge.
    const facing = (o) => dot(o.face.n, sub(B.eye, o.c)) > 0;
    const pass = (o) => (!facing(o) ? 0 : o.part === 'gap' ? 1 : 2);
    list.sort((a, b) => pass(a) - pass(b) || faceZ.get(b.i) - faceZ.get(a.i) || a.i - b.i || a.order - b.order);
    for (const o of list) {
      ctx.beginPath();
      o.sp.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      if (o.part === 'gap') {
        ctx.fillStyle = fitted ? colors.lead : colors.gap;
        ctx.fill();
        continue;
      }
      const outside = dot(o.n, o.face.n) > 0.5, inside = dot(o.n, o.face.n) < -0.5;
      ctx.fillStyle = inside ? colors.back : fitted ? colors.glass : o.face.tint ? hexOf(o.face.tint) : o.face.kind >= 0 ? colors.stamp : colors.glass;
      ctx.fill();
      ctx.fillStyle = '#000';
      ctx.globalAlpha = o.part === 'side' ? 0.35 : 0.28 * (1 - o.lit);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = colors.line;
      ctx.lineWidth = 0.6 * dpr;
      ctx.stroke();
      const warn = mesh.warn?.[o.i];
      if (outside && (warn || o.i === selected)) {
        ctx.save();
        ctx.clip();
        ctx.strokeStyle = o.i === selected ? colors.sel : colors.warn;
        ctx.lineWidth = (o.i === selected ? 6 : 3) * dpr;
        if (o.i !== selected) ctx.setLineDash([4 * dpr, 3 * dpr]);
        ctx.stroke();
        ctx.restore();
      }
    }
    return list;
  }

  function polys() {
    const out = [];
    if (mesh?.solids && !bare) return solidPolys();
    if (mesh && !bare) {
      const V = mesh.verts;
      mesh.faces.forEach((f, i) => out.push({ pts: f.v.map((k) => [V[k * 3], V[k * 3 + 1], V[k * 3 + 2]]), face: f, i }));
    } else if (surf) {
      const { P, nu, nv } = surf, si = bare ? 1 : 3, sj = bare ? 1 : 2;
      for (let j = 0; j < nv; j += sj) for (let i = 0; i < nu; i += si) {
        const q = (a, b) => P[Math.min(nv, b) * (nu + 1) + Math.min(nu, a)].p;
        out.push({ pts: [q(i, j), q(i + si, j), q(i + si, j + sj), q(i, j + sj)] });
      }
    }
    return out;
  }

  function draw() {
    frame = 0;
    const rect = canvas.getBoundingClientRect();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(rect.width * dpr)), h = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    W = w; H = h;
    readColors();
    if (shape && !placed) { cam.dist = fit(); placed = true; }
    if (render && shape && mesh?.pieces && drawRender()) return;
    if (bare && shape && drawSmooth()) return;
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, W, H);
    if (!shape) return;
    B = basis();
    const light = norm(add(mul(B.f, -1), add(mul(B.u, 0.6), mul(B.r, -0.4))));
    let list = polys().map((o) => {
      const sp = o.pts.map(project);
      const c = o.pts.reduce((a, p) => add(a, mul(p, 1 / o.pts.length)), [0, 0, 0]);
      const n = o.n || (o.face ? o.face.n : norm(cross(sub(o.pts[1], o.pts[0]), sub(o.pts[2], o.pts[0]))));
      const front = dot(n, sub(B.eye, o.part ? o.pts[0] : c)) > 0;
      return { ...o, sp, z: sp.reduce((a, q) => a + q[2], 0) / sp.length, front, lit: Math.abs(dot(n, light)), c: o.c || c };
    }).filter((o) => o.sp.every((q) => q[2] > 1));
    // Pieces wholly hidden behind nearer ones aren't drawn: a piece is drawn
    // if it's nearest anywhere on the depth map, or its outline or middle
    // can be seen (a piece's walls and faces go together).
    const hidden = new Map();
    const isHidden = (o) => !(o.sp.some(seenAt) || seenAt(project(o.c)));
    const shown = depthMap().shown;
    for (const o of list) if (o.part === 'gap' || (!o.part && o.face)) hidden.set(o.i, !shown.has(o.i) && isHidden(o));
    list = list.filter((o) => (o.face ? !hidden.get(o.i) : !isHidden(o)));
    ctx.lineJoin = 'round';
    if (mesh?.solids && !bare) drawLabels(drawSolid(list, light).filter((o) => o.part === 'cap' && dot(o.n, o.face.n) > 0));
    else drawFlat(list);
    if (bare && wires) drawWires();
    if ((ghost || glassAt) && !bare && mesh) drawGhost(light);
    if (!bare && wires) drawWires();
    if (fitted && !bare && mesh) drawFit();
    drawTop();
  }

  let after = null, placed = false;
  // How far off the whole lamp shows, in height and in width (a phone is
  // narrower than the lamp is wide).
  function fit() {
    const { maxR, minY, maxY } = shape, r = canvas.getBoundingClientRect();
    const high = (1.2 * Math.hypot(maxR, (maxY - minY) / 2)) / Math.sin((17.5 * Math.PI) / 180);
    const w = r.width - inset[0] - inset[1];
    if (w < 50 || r.height < 50) return high;
    return Math.max(high, (1.08 * maxR) / Math.sin(Math.atan((w / r.height) * Math.tan((17.5 * Math.PI) / 180))));
  }

  function drawRender() {
    if (!glReady()) return false;
    B = basis();
    if (sceneOf !== mesh || sceneJig !== jig) { gl.setScene(buildScene(mesh, mesh.pieces, mesh.glass, jig)); sceneOf = mesh; sceneJig = jig; }
    const mid = [0, (shape.minY + shape.maxY) / 2, 0], [bx, by, bz] = project(mid), size = Math.max(shape.maxR, (shape.maxY - shape.minY) / 2);
    gl.draw({ ...B, W, H, cx: CX(), ...depths() }, bz > 1 ? [(bx / W) * 2 - 1, 1 - (by / H) * 2, (2.2 * size * B.focal) / bz / H] : [0, 0, 0.0001]);
    copyGl();
    // The selected piece's outline, over the render.
    const s = selected >= 0 && mesh.solids?.[selected];
    if (s) {
      ctx.beginPath();
      s.hi.map(project).forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.strokeStyle = colors.sel;
      ctx.lineWidth = 3 * dpr;
      ctx.stroke();
    }
    drawTop();
    return true;
  }

  // The bare shape, smooth, with WebGL; the lines and the pieces (lightly
  // tinted) drawn over it. False where WebGL isn't there.
  // WebGL draws off the page and its picture is copied into the view, under
  // the lines and marks: as two canvases on the page, a phone may show them a
  // frame apart, and they shook against each other as the lamp turned.
  function glReady() {
    if (!gl) {
      glCanvas = document.createElement('canvas');
      gl = createRender(glCanvas);
    }
    return gl.ok;
  }
  // (Right after it's drawn: the picture is gone by the next task.)
  // The nearest and farthest the lamp (and holder) can be: tight, as some
  // phones' depth is coarse, and lines flicker on the shade with a wide range.
  function depths() {
    const far = cam.dist + Math.hypot(...cam.pan), size = 1.5 * Math.hypot(shape.maxR, shape.maxY - shape.minY);
    return { near: Math.max(10, cam.dist - Math.hypot(...cam.pan) - size), far: far + size };
  }
  function copyGl() {
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(glCanvas, 0, 0);
  }
  const rgbOf = (c) => {
    ctx.fillStyle = '#000';
    ctx.fillStyle = c;
    const v = ctx.fillStyle;
    if (v[0] === '#') return [1, 3, 5].map((k) => parseInt(v.slice(k, k + 2), 16) / 255);
    const m = v.match(/[\d.]+/g) || [0, 0, 0];
    return m.slice(0, 3).map((x) => Number(x) / 255);
  };
  function drawSmooth() {
    if (!glReady()) return false;
    B = basis();
    if (surfOf !== shape) { gl.setSurface(surfaceData(shape)); surfOf = shape; sceneOf = null; }
    const light = norm(add(mul(B.f, -1), add(mul(B.u, 0.6), mul(B.r, -0.4))));
    const tintKey = colors.stamp;
    if (tintOf?.areas !== areas || tintOf.key !== tintKey) { gl.setTint(tintMap()); tintOf = { areas, key: tintKey }; }
    if (linesOf !== wires) { gl.setLines(wires || []); linesOf = wires; }
    const cam3 = { ...B, W, H, cx: CX(), ...depths() };
    gl.drawSurface(cam3, { bg: rgbOf(colors.bg), front: rgbOf(colors.glass), back: rgbOf(colors.back), light });
    gl.drawLines(cam3, rgbOf(colors.lead), 1.5 * dpr);
    copyGl();
    drawTop();
    return true;
  }
  // Pieces on the bare shape: a light tint, painted flat (round the lamp
  // across, down the profile down) and laid on the shape, so it follows
  // its curves and hides behind them.
  function tintMap() {
    const c = document.createElement('canvas'), w = c.width = 2048, h = c.height = 1024, g = c.getContext('2d');
    for (const a of areas || []) {
      if (a.hole) continue;
      g.fillStyle = a.tint ? hexOf(a.tint) : colors.stamp;
      g.globalAlpha = a.tint ? 0.55 : 0.16;
      // (A piece across where the map starts shows at both its ends.)
      for (const turn of [-w, 0, w]) {
        g.beginPath();
        a.pts.forEach(([th, t], k) => { const x = (th / TAU) * w + turn, y = t * h; if (k) g.lineTo(x, y); else g.moveTo(x, y); });
        g.fill();
      }
    }
    return c;
  }

  function drawFlat(list) {
    list.sort((a, b) => b.z - a.z);
    for (const o of list) {
      ctx.beginPath();
      o.sp.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      if (o.face) {
        const warn = mesh.warn?.[o.i];
        ctx.fillStyle = !o.front ? colors.back : o.face.tint ? hexOf(o.face.tint) : o.face.kind >= 0 ? colors.stamp : colors.glass;
        ctx.globalAlpha = 1;
        ctx.fill();
        ctx.fillStyle = '#000';
        ctx.globalAlpha = o.front ? 0.28 * (1 - o.lit) : 0.1;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = colors.lead;
        ctx.lineWidth = 1.6 * dpr;
        ctx.stroke();
        if (o.front && (warn || o.i === selected)) {
          ctx.save();
          ctx.clip();
          ctx.strokeStyle = o.i === selected ? colors.sel : colors.warn;
          ctx.lineWidth = (o.i === selected ? 6 : 3) * dpr;
          if (o.i !== selected) ctx.setLineDash([4 * dpr, 3 * dpr]);
          ctx.stroke();
          ctx.restore();
        }
      } else if (bare) {
        // Fine cells, shaded hard so bumps show; outlined in their own
        // shade so no seams show between them.
        ctx.fillStyle = o.front ? colors.glass : colors.back;
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = 0.6 * dpr;
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = ctx.strokeStyle = '#000';
        ctx.globalAlpha = o.front ? 0.6 * (1 - o.lit) ** 1.5 : 0.15;
        ctx.fill();
        ctx.stroke();
        ctx.globalAlpha = 1;
      } else {
        ctx.fillStyle = o.front ? colors.glass : colors.back;
        ctx.fill();
        ctx.fillStyle = '#000';
        ctx.globalAlpha = o.front ? 0.25 * (1 - o.lit) : 0.1;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = colors.line;
        ctx.lineWidth = 1 * dpr;
        ctx.stroke();
      }
    }
    drawLabels(list.filter((o) => o.front && o.face));
  }

  // The bare surface, faint and shaded, front faces only.
  function drawGhost(light) {
    if (!ghostCells) {
      // Cells of the surface, with their outward normals (worked out once per shape).
      const { P, nu, nv } = surf, k = 2;
      const q = (a, b) => P[Math.min(nv, b) * (nu + 1) + Math.min(nu, a)];
      ghostCells = [];
      for (let j = 0; j < nv; j += k) for (let i = 0; i < nu; i += k) {
        const c = q(i, j), d = q(i + k, j + k);
        ghostCells.push({ th: (c.th + d.th) / 2, t: (c.t + d.t) / 2, pts: [q(i, j).p, q(i + k, j).p, q(i + k, j + k).p, q(i, j + k).p], n: shape.frame((c.th + d.th) / 2, (c.t + d.t) / 2).n, c: shape.point((c.th + d.th) / 2, (c.t + d.t) / 2) });
      }
    }
    // (With gaps, only they are hinted at: cells are too coarse for the edges
    // of a piece.)
    for (const g of ghostCells) if (g.of !== glassAt) { g.of = glassAt; g.gap = !!glassAt && !glassAt(g.th, g.t); }
    const gaps = ghostCells.some((g) => g.gap);
    for (const g of ghostCells) {
      if (gaps ? !g.gap : !ghost) continue;
      // Only the side facing out shows: the inside stays clear.
      if (dot(g.n, sub(B.eye, g.c)) <= 0) continue;
      const sp = g.pts.map(project);
      if (sp.some((p) => p[2] <= 1)) continue;
      ctx.beginPath();
      sp.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fillStyle = g.gap ? colors.line : colors.ghost;
      ctx.globalAlpha = g.gap ? 0.12 : 0.08 + 0.2 * Math.abs(dot(g.n, light)) ** 2;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // The lead lines over the bare surface: each a run of points on it, with
  // the surface normal at each, hidden where it faces away.
  function drawWires() {
    ctx.strokeStyle = colors.lead;
    ctx.lineWidth = 1.5 * dpr;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (const w of wires) trace(w.pts, w.n, false, true);
    ctx.stroke();
    ctx.lineCap = 'butt';
  }

  // Every seam, thin where the pieces meet as asked, then wider in amber and
  // wider still in red the more gap or step there is.
  function drawFit() {
    ctx.lineCap = 'round';
    [[colors.wire, 1], [colors.gap, 3.5], [colors.warn, 6]].forEach(([colour, w], level) => {
      ctx.strokeStyle = colour;
      ctx.lineWidth = w * dpr;
      ctx.beginPath();
      for (const s of fitted.seams) if (s.level === level) for (const e of s.edges) trace(e, [s.n, s.n], false, false);
      ctx.stroke();
    });
    ctx.lineCap = 'butt';
  }

  // Adds a run of points to the path, leaving out what faces away (with
  // normals) or is behind something: checked every few pixels, so a line
  // partly hidden shows just the part that isn't. onShape: behind the
  // shape, not only the pieces.
  function trace(pts, n, closed = false, onShape = false) {
    const at = pts.map(project), m = depthMap(onShape), step = 3 * dpr;
    let on = false;
    const put = (x, y, ok) => { if (ok) { if (on) ctx.lineTo(x, y); else ctx.moveTo(x, y); } on = ok; };
    const faces = (k) => !n || dot(n[k], sub(B.eye, pts[k])) >= 0;
    const last = closed ? pts.length : pts.length - 1;
    for (let k = 0; k < last; k++) {
      const a = at[k], b = at[(k + 1) % pts.length];
      if (a[2] <= 1 || b[2] <= 1 || !faces(k) || !faces((k + 1) % pts.length)) { on = false; continue; }
      const c = Math.max(1, Math.min(400, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step)));
      for (let i = on ? 1 : 0; i <= c; i++) {
        const q = [0, 1, 2].map((d) => a[d] + ((b[d] - a[d]) * i) / c);
        put(q[0], q[1], openAt(q, m));
      }
    }
  }
  // As seenAt, but by the farthest thing drawn right round the point, so a
  // line on the edge of a fold is whole.
  function openAt(q, m) {
    const cx = Math.floor(q[0] / m.s), cy = Math.floor(q[1] / m.s);
    let far = -Infinity;
    for (const [x, y] of [[cx, cy], [cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]]) {
      if (x < 0 || y < 0 || x >= m.gw || y >= m.gh) return true;
      far = Math.max(far, m.z[y * m.gw + x]);
    }
    return q[2] <= far + m.tol;
  }

  function drawLabels(list) {
    if (labels && mesh) {
      ctx.font = `${11 * dpr}px ui-monospace, Menlo, Consolas, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const o of list) {
        if (!labels[o.i]) continue;
        const [x, y] = project(o.c);
        ctx.fillStyle = colors.glass;
        const tw = ctx.measureText(labels[o.i]).width + 4 * dpr;
        ctx.fillRect(x - tw / 2, y - 7 * dpr, tw, 14 * dpr);
        ctx.fillStyle = colors.text;
        ctx.fillText(labels[o.i], x, y);
      }
    }
  }

  function drawTop() {
    for (const ov of overlays) {
      if (ov.orb) {
        // An orb: filled when fixed, hollow when placed by filling, small on a
        // stamped edge, square for a stamped panel; hidden round the back.
        if ((ov.n && dot(ov.n, sub(B.eye, ov.orb)) < 0) || !seen(ov.orb)) continue;
        const [x, y] = project(ov.orb);
        const r = (ov.style === 'edge' ? 3 : ov.style === 'stamp' || ov.style === 'hole' ? 4.5 : 5.5) * dpr * (ov.active ? 1.5 : 1);
        ctx.beginPath();
        if (ov.style === 'stamp' || ov.style === 'hole') ctx.rect(x - r, y - r, 2 * r, 2 * r);
        else ctx.arc(x, y, r, 0, TAU);
        ctx.fillStyle = ov.style === 'fixed' || ov.style === 'stamp' || ov.active ? colors.sel : colors.bg;
        ctx.fill();
        ctx.strokeStyle = ov.style === 'fixed' || ov.style === 'stamp' ? colors.bg : colors.sel;
        ctx.lineWidth = (ov.style === 'edge' ? 1.5 : 2) * dpr;
        ctx.stroke();
        if (ov.active) {
          ctx.beginPath();
          ctx.arc(x, y, r + 4 * dpr, 0, TAU);
          ctx.strokeStyle = colors.sel;
          ctx.stroke();
        }
        continue;
      }
      if (ov.node) {
        // A node of the lead lines: a small ring, filled when selected;
        // hidden round the back.
        if ((ov.n && dot(ov.n, sub(B.eye, ov.node)) < 0) || !seen(ov.node)) continue;
        const [x, y] = project(ov.node), r = (ov.active ? 5 : 2.5) * dpr;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.fillStyle = ov.active ? colors.sel : colors.bg;
        ctx.fill();
        ctx.strokeStyle = colors.sel;
        ctx.lineWidth = 1.5 * dpr;
        ctx.stroke();
        continue;
      }
      if (ov.copy) {
        // A copy of a selected node, which moves with it: a hollow ring.
        const [x, y] = project(ov.copy), r = 5 * dpr;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.strokeStyle = colors.sel;
        ctx.lineWidth = 1.5 * dpr;
        ctx.setLineDash([2.5 * dpr, 2 * dpr]);
        ctx.stroke();
        ctx.setLineDash([]);
        continue;
      }
      if (ov.handle) {
        // A curve's handle: a small filled circle.
        const [x, y] = project(ov.handle), r = 4.5 * dpr;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.fillStyle = colors.sel;
        ctx.fill();
        ctx.strokeStyle = colors.bg;
        ctx.lineWidth = 1.5 * dpr;
        ctx.stroke();
        continue;
      }
      if (ov.snap) {
        // Where a click will land: a ring on a node, a triangle on the middle
        // of a line, a square on a point of an axis, a diamond on a line, a
        // cross on an axis or guide, a small ring anywhere else; with what
        // it snaps to in words.
        const [x, y] = project(ov.snap), r = (ov.kind === 'node' ? 9 : ov.kind === 'free' ? 4 : 7) * dpr;
        ctx.beginPath();
        if (ov.kind === 'line') { ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath(); }
        else if (ov.kind === 'mid') { ctx.moveTo(x, y - r); ctx.lineTo(x + r, y + r * 0.8); ctx.lineTo(x - r, y + r * 0.8); ctx.closePath(); }
        else if (ov.kind === 'axisPoint') ctx.rect(x - r * 0.85, y - r * 0.85, r * 1.7, r * 1.7);
        else if (ov.kind === 'guide' || ov.kind === 'axis') { ctx.moveTo(x - r, y - r); ctx.lineTo(x + r, y + r); ctx.moveTo(x + r, y - r); ctx.lineTo(x - r, y + r); }
        else ctx.arc(x, y, r, 0, TAU);
        ctx.strokeStyle = colors.bg;
        ctx.lineWidth = 4 * dpr;
        ctx.stroke();
        ctx.strokeStyle = colors.sel;
        ctx.lineWidth = 2 * dpr;
        ctx.stroke();
        if (ov.touch) {
          // A wide ring round it, to be seen past a finger.
          ctx.beginPath();
          ctx.arc(x, y, 32 * dpr, 0, TAU);
          ctx.lineWidth = (ov.kind === 'free' ? 1 : 2.5) * dpr;
          ctx.stroke();
        }
        if (ov.text) {
          ctx.font = `${12 * dpr}px system-ui, sans-serif`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          const tw = ctx.measureText(ov.text).width;
          let left = x + 16 * dpr + tw + 6 * dpr > W ? x - 16 * dpr - tw : x + 16 * dpr, ty = Math.max(12 * dpr, y - 16 * dpr);
          // (Clear of the finger: well above it, or below near the top.)
          if (ov.touch) { left = Math.max(6 * dpr, Math.min(W - tw - 6 * dpr, x - tw / 2)); ty = y > 80 * dpr ? y - 58 * dpr : y + 58 * dpr; }
          ctx.fillStyle = colors.bg;
          ctx.fillRect(left - 4 * dpr, ty - 9 * dpr, tw + 8 * dpr, 18 * dpr);
          ctx.fillStyle = colors.sel;
          ctx.fillText(ov.text, left, ty);
        }
        continue;
      }
      if (ov.tick) {
        // The end of an axis: a small cross; hidden round the back.
        if (dot(ov.n, sub(B.eye, ov.tick)) < 0 || !seen(ov.tick)) continue;
        const [x, y] = project(ov.tick), r = 3.5 * dpr;
        ctx.beginPath();
        ctx.moveTo(x - r, y - r); ctx.lineTo(x + r, y + r); ctx.moveTo(x + r, y - r); ctx.lineTo(x - r, y + r);
        ctx.strokeStyle = colors.sel;
        ctx.lineWidth = 1.5 * dpr;
        ctx.stroke();
        continue;
      }
      if (ov.dot) {
        // A handle: a square, filled when it's the active one.
        const [x, y] = project(ov.dot), r = (ov.active ? 7 : 5) * dpr;
        ctx.fillStyle = ov.active ? colors.sel : colors.bg;
        ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
        ctx.strokeStyle = colors.sel;
        ctx.lineWidth = 2 * dpr;
        ctx.strokeRect(x - r, y - r, 2 * r, 2 * r);
        continue;
      }
      ctx.beginPath();
      // (Off the shape, as a handle's line or a straight cut is: all of it.)
      if (ov.free) {
        ov.pts.map(project).forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        if (!ov.open) ctx.closePath();
      } else trace(ov.pts, ov.n, !ov.open);
      ctx.setLineDash(ov.dash ? [5 * dpr, 4 * dpr] : []);
      ctx.strokeStyle = colors.sel;
      ctx.lineWidth = (ov.thin ? 1.25 : 2.5) * dpr;
      ctx.globalAlpha = ov.faint ? 0.55 : 1;
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.setLineDash([]);
    }
    if (band) {
      const r = canvas.getBoundingClientRect();
      const x = (Math.min(band.x0, band.x1) - r.left) * dpr, y = (Math.min(band.y0, band.y1) - r.top) * dpr;
      ctx.setLineDash([4 * dpr, 3 * dpr]);
      ctx.strokeStyle = colors.sel;
      ctx.lineWidth = 1 * dpr;
      ctx.strokeRect(x, y, Math.abs(band.x1 - band.x0) * dpr, Math.abs(band.y1 - band.y0) * dpr);
      ctx.setLineDash([]);
    }
    if (focusMark) {
      ctx.strokeStyle = colors.sel;
      ctx.lineWidth = 2 * dpr;
      const s = 10 * dpr;
      ctx.beginPath();
      ctx.moveTo(CX() - s, H / 2); ctx.lineTo(CX() + s, H / 2);
      ctx.moveTo(CX(), H / 2 - s); ctx.lineTo(CX(), H / 2 + s);
      ctx.stroke();
    }
  }

  const redraw = () => { if (!frame) frame = requestAnimationFrame(() => { draw(); after?.(); }); };
  new ResizeObserver(redraw).observe(canvas);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', redraw);
  new MutationObserver(redraw).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

  return {
    cam,
    setShape(s) {
      const first = !shape;
      shape = s;
      buildSurface();
      cam.target = [0, (s.minY + s.maxY) / 2, 0];
      if (first) placed = false;
      redraw();
    },
    setMesh(m) { mesh = m; redraw(); },
    setBand(b) { band = b ? { ...b } : null; redraw(); },
    setBare(on) { if (bare !== on) { bare = on; redraw(); } },
    // Pieces shown as tints on the bare shape: [{pts, n, c, tint, hole, sel}].
    setAreas(list) { areas = list; redraw(); },
    setGhost(on) { if (ghost !== on) { ghost = on; redraw(); } },
    // The piece holder to show with the finished lamp (triangles), or null.
    setJig(tris) { jig = tris; redraw(); },
    // The finished lamp (WebGL), or the editing view. False where WebGL
    // isn't there.
    setRender(on) {
      render = on;
      draw();
      return !on || !!gl?.ok;
    },
    // Lines drawn on the bare surface: [{pts, n}] (points and their normals).
    setGlass(fn) { if (glassAt !== fn) { glassAt = fn; redraw(); } },
    setFit(f) { if (fitted !== f) { fitted = f; redraw(); } },
    setWires(list) { wires = list; redraw(); },
    setOverlays(list) { overlays = list; redraw(); },
    setLabels(l) { labels = l; redraw(); },
    setSelected(i) { selected = i; redraw(); },
    setFocusMark(on) { focusMark = on; redraw(); },
    orbit(dx, dy) {
      cam.yaw -= dx;
      cam.pitch = Math.max(-1.45, Math.min(1.45, cam.pitch + dy));
      redraw();
    },
    // Moves the view by dx, dy CSS pixels, as a middle-drag does in a CAD
    // program: the lamp follows the pointer. Never so far it's lost.
    pan(dx, dy) {
      B = basis();
      const k = (cam.dist / B.focal) * dpr, s = shape ? Math.max(shape.maxR, shape.maxY - shape.minY) : 300;
      let p = add(cam.pan, add(mul(B.r, -dx * k), mul(B.u, dy * k)));
      const l = Math.hypot(...p);
      if (l > 1.5 * s) p = mul(p, (1.5 * s) / l);
      cam.pan = p;
      redraw();
    },
    resetPan() { cam.pan = [0, 0, 0]; redraw(); },
    // Turns the lamp so a place facing n (outward) faces the viewer.
    turnTo(n) {
      cam.yaw = Math.atan2(n[0], n[2]);
      cam.pitch = Math.max(-1.2, Math.min(1.2, Math.asin(Math.max(-1, Math.min(1, n[1])))));
      redraw();
    },
    zoom(f) {
      const s = shape ? Math.max(shape.maxR, shape.maxY - shape.minY) : 300;
      cam.dist = Math.max(s * 1.2, Math.min(s * 12, cam.dist * f));
      redraw();
    },
    // Zooms round a client position, which stays where it is.
    zoomAt(clientX, clientY, f) {
      const [cx, cy] = this.centreClient(), was = cam.dist;
      this.zoom(f);
      const k = was / cam.dist;
      this.pan((clientX - cx) * (1 - k), (clientY - cy) * (1 - k));
    },
    // Moved or zoomed from where it starts; and back there.
    moved() { if (!shape) return false; const d = fit(); return Math.hypot(...cam.pan) > d * 0.01 || Math.abs(cam.dist / d - 1) > 0.02; },
    home() { cam.pan = [0, 0, 0]; placed = false; redraw(); },
    // Called after each drawing.
    onDraw(fn) { after = fn; },
    // Point on the shape under a client position (CSS pixels), or null.
    pickClient(clientX, clientY) {
      const r = canvas.getBoundingClientRect();
      return pick((clientX - r.left) * dpr, (clientY - r.top) * dpr);
    },
    pickCentre() { return pick(CX(), H / 2); },
    // Parts of the view covered by floating boxes (CSS pixels from the left
    // and right edges): the lamp centres in what's left.
    setInsets(left, right) { inset = [left, right]; redraw(); },
    // Like pickClient, but a point just off the lamp lands on its nearest
    // visible edge or rim (within maxPx CSS pixels), so nothing is placed off
    // the shade. Points past a rim come back with t exactly 0 or 1.
    pickNear(clientX, clientY, maxPx = 80) {
      const r = canvas.getBoundingClientRect();
      const sx = (clientX - r.left) * dpr, sy = (clientY - r.top) * dpr;
      const hit = pick(sx, sy);
      if (hit || !surf) return hit;
      B = basis();
      const lim = (maxPx * dpr) ** 2, cand = [];
      surf.P.forEach((q, k) => {
        const [x, y, z] = project(q.p);
        const d = (x - sx) ** 2 + (y - sy) ** 2;
        if (z > 0 && d < lim) cand.push([d, x, y, k]);
      });
      cand.sort((a, b) => a[0] - b[0]);
      const cell = (TAU / surf.nu) * 2.5, row = 2.5 / surf.nv;
      for (const [, x, y, k] of cand.slice(0, 40)) {
        const q = surf.P[k], l = Math.hypot(sx - x, sy - y) || 1;
        // Seen at all: a step into the lamp, away from the pointer, hits near it.
        let ix = x - ((sx - x) / l) * 2 * dpr, iy = y - ((sy - y) / l) * 2 * dpr;
        let best = pick(ix, iy);
        if (!best) continue;
        const dth = Math.abs(((best.th - q.th + TAU * 1.5) % TAU) - Math.PI);
        if (dth > cell || Math.abs(best.t - q.t) > row) continue;
        // Then the edge between there and the pointer.
        let ox = sx, oy = sy;
        for (let n = 0; n < 16; n++) {
          const mx = (ix + ox) / 2, my = (iy + oy) / 2, m = pick(mx, my);
          if (m) { best = m; ix = mx; iy = my; } else { ox = mx; oy = my; }
        }
        if (best.t < 0.02) best.t = 0;
        else if (best.t > 0.98) best.t = 1;
        return best;
      }
      return null;
    },
    // As toClient, for many points at once.
    projector() {
      B = basis();
      const r = canvas.getBoundingClientRect();
      return (p) => { const [x, y] = project(p); return [r.left + x / dpr, r.top + y / dpr]; };
    },
    // A 3D point in client coordinates (CSS pixels).
    toClient(p) {
      B = basis();
      const r = canvas.getBoundingClientRect(), [x, y] = project(p);
      return [r.left + x / dpr, r.top + y / dpr];
    },
    // Whether a point with normal n faces the camera.
    // Facing the viewer, and not hidden behind another part of the lamp.
    facing(p, n) { B = basis(); return dot(n, sub(B.eye, p)) > 0 && seen(p); },
    centreClient() { const r = canvas.getBoundingClientRect(); return [r.left + CX() / dpr, r.top + r.height / 2]; },
    // Face index under a client position.
    faceAt(clientX, clientY) {
      if (!mesh) return -1;
      const r = canvas.getBoundingClientRect();
      const x = (clientX - r.left) * dpr, y = (clientY - r.top) * dpr;
      B = basis();
      let best = -1, bz = Infinity;
      const V = mesh.verts;
      mesh.faces.forEach((f, i) => {
        const sp = f.v.map((k) => project([V[k * 3], V[k * 3 + 1], V[k * 3 + 2]]));
        let inside = false;
        for (let a = 0, b = sp.length - 1; a < sp.length; b = a++) {
          if ((sp[a][1] > y) !== (sp[b][1] > y) && x < ((sp[b][0] - sp[a][0]) * (y - sp[a][1])) / (sp[b][1] - sp[a][1]) + sp[a][0]) inside = !inside;
        }
        const z = sp.reduce((s, q) => s + q[2], 0) / sp.length;
        if (inside && z < bz) { bz = z; best = i; }
      });
      return best;
    },
    redraw,
  };
}
