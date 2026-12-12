// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// The 3D view: flat polygons drawn back to front on a 2D canvas, an orbiting
// camera, and picking points on the shape under the pointer. Draws only when
// something changed.

import { TAU, sub, dot, cross, norm, add, mul } from './shape.js';

export function createView(canvas) {
  const ctx = canvas.getContext('2d');
  const cam = { yaw: 0.6, pitch: 0.35, dist: 900, target: [0, 100, 0] };
  let shape = null, surf = null, mesh = null;
  let overlays = [], labels = null, selected = -1, focusMark = false, colors = {};
  let frame = 0, W = 1, H = 1, dpr = 1;

  const readColors = () => {
    const cs = getComputedStyle(canvas);
    const v = (n) => cs.getPropertyValue(n).trim();
    colors = {
      glass: v('--lp-glass'), back: v('--lp-back'), stamp: v('--lp-stamp'), lead: v('--lp-lead'),
      warn: v('--danger'), sel: v('--tool'), line: v('--lp-wire'), text: v('--text'), bg: v('--lp-bg'), gap: v('--lp-gap'),
    };
  };

  function basis() {
    const cp = Math.cos(cam.pitch), eye = add(cam.target, [Math.sin(cam.yaw) * cp * cam.dist, Math.sin(cam.pitch) * cam.dist, Math.cos(cam.yaw) * cp * cam.dist]);
    const f = norm(sub(cam.target, eye));
    const r = norm(cross(f, [0, 1, 0]));
    const u = cross(r, f);
    return { eye, f, r, u, focal: (0.5 * H) / Math.tan((35 * Math.PI) / 360) };
  }
  let B = null;
  const project = (p) => {
    const v = sub(p, B.eye), z = dot(v, B.f);
    return [W / 2 + (dot(v, B.r) * B.focal) / z, H / 2 - (dot(v, B.u) * B.focal) / z, z];
  };

  // Display and picking mesh of the bare shape.
  function buildSurface() {
    const nu = 96, nv = 40, P = [], T = [];
    for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) P.push({ th: (i * TAU) / nu, t: j / nv, p: shape.point((i * TAU) / nu, j / nv) });
    const id = (i, j) => j * (nu + 1) + i;
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      T.push([id(i, j), id(i + 1, j), id(i + 1, j + 1)], [id(i, j), id(i + 1, j + 1), id(i, j + 1)]);
    }
    surf = { P, T, nu, nv };
  }

  function pick(sx, sy) {
    if (!surf) return null;
    B = basis();
    const d = norm(add(B.f, add(mul(B.r, (sx - W / 2) / B.focal), mul(B.u, -(sy - H / 2) / B.focal))));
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
        best = { dist: t, th: w * a.th + u * b.th + v * c.th, t: w * a.t + u * b.t + v * c.t };
      }
    }
    if (!best) return null;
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
      out.push({ ...group, part: 'gap', order: 0, pts, n });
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
    list.sort((a, b) => faceZ.get(b.i) - faceZ.get(a.i) || a.i - b.i || a.order - b.order);
    for (const o of list) {
      ctx.beginPath();
      o.sp.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      if (o.part === 'gap') {
        ctx.fillStyle = colors.gap;
        ctx.fill();
        continue;
      }
      const outside = dot(o.n, o.face.n) > 0.5, inside = dot(o.n, o.face.n) < -0.5;
      ctx.fillStyle = inside ? colors.back : o.face.kind >= 0 ? colors.stamp : colors.glass;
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
    if (mesh?.solids) return solidPolys();
    if (mesh) {
      const V = mesh.verts;
      mesh.faces.forEach((f, i) => out.push({ pts: f.v.map((k) => [V[k * 3], V[k * 3 + 1], V[k * 3 + 2]]), face: f, i }));
    } else if (surf) {
      const { P, nu, nv } = surf;
      for (let j = 0; j < nv; j += 2) for (let i = 0; i < nu; i += 3) {
        const q = (a, b) => P[Math.min(nv, b) * (nu + 1) + Math.min(nu, a)].p;
        out.push({ pts: [q(i, j), q(i + 3, j), q(i + 3, j + 2), q(i, j + 2)] });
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
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, W, H);
    if (!shape) return;
    B = basis();
    const light = norm(add(mul(B.f, -1), add(mul(B.u, 0.6), mul(B.r, -0.4))));
    const list = polys().map((o) => {
      const sp = o.pts.map(project);
      const c = o.pts.reduce((a, p) => add(a, mul(p, 1 / o.pts.length)), [0, 0, 0]);
      const n = o.n || (o.face ? o.face.n : norm(cross(sub(o.pts[1], o.pts[0]), sub(o.pts[2], o.pts[0]))));
      const front = dot(n, sub(B.eye, o.part ? o.pts[0] : c)) > 0;
      return { ...o, sp, z: sp.reduce((a, q) => a + q[2], 0) / sp.length, front, lit: Math.abs(dot(n, light)), c: o.c || c };
    }).filter((o) => o.sp.every((q) => q[2] > 1));
    ctx.lineJoin = 'round';
    if (mesh?.solids) drawLabels(drawSolid(list, light).filter((o) => o.part === 'cap' && dot(o.n, o.face.n) > 0));
    else drawFlat(list);
    drawTop();
  }

  function drawFlat(list) {
    list.sort((a, b) => b.z - a.z);
    for (const o of list) {
      ctx.beginPath();
      o.sp.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      if (o.face) {
        const warn = mesh.warn?.[o.i];
        ctx.fillStyle = !o.front ? colors.back : o.face.kind >= 0 ? colors.stamp : colors.glass;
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
        if (ov.n && dot(ov.n, sub(B.eye, ov.orb)) < 0) continue;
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
        if (ov.n && dot(ov.n, sub(B.eye, ov.node)) < 0) continue;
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
      ov.pts.map(project).forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      if (!ov.open) ctx.closePath();
      ctx.setLineDash(ov.dash ? [5 * dpr, 4 * dpr] : []);
      ctx.strokeStyle = colors.sel;
      ctx.lineWidth = 2.5 * dpr;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (focusMark) {
      ctx.strokeStyle = colors.sel;
      ctx.lineWidth = 2 * dpr;
      const s = 10 * dpr;
      ctx.beginPath();
      ctx.moveTo(W / 2 - s, H / 2); ctx.lineTo(W / 2 + s, H / 2);
      ctx.moveTo(W / 2, H / 2 - s); ctx.lineTo(W / 2, H / 2 + s);
      ctx.stroke();
    }
  }

  const redraw = () => { if (!frame) frame = requestAnimationFrame(draw); };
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
      if (first) cam.dist = (1.2 * Math.hypot(s.maxR, (s.maxY - s.minY) / 2)) / Math.sin((17.5 * Math.PI) / 180);
      redraw();
    },
    setMesh(m) { mesh = m; redraw(); },
    setOverlays(list) { overlays = list; redraw(); },
    setLabels(l) { labels = l; redraw(); },
    setSelected(i) { selected = i; redraw(); },
    setFocusMark(on) { focusMark = on; redraw(); },
    orbit(dx, dy) {
      cam.yaw -= dx;
      cam.pitch = Math.max(-1.45, Math.min(1.45, cam.pitch + dy));
      redraw();
    },
    zoom(f) {
      const s = shape ? Math.max(shape.maxR, shape.maxY - shape.minY) : 300;
      cam.dist = Math.max(s * 1.2, Math.min(s * 12, cam.dist * f));
      redraw();
    },
    // Point on the shape under a client position (CSS pixels), or null.
    pickClient(clientX, clientY) {
      const r = canvas.getBoundingClientRect();
      return pick((clientX - r.left) * dpr, (clientY - r.top) * dpr);
    },
    pickCentre() { return pick(W / 2, H / 2); },
    // A 3D point in client coordinates (CSS pixels).
    toClient(p) {
      B = basis();
      const r = canvas.getBoundingClientRect(), [x, y] = project(p);
      return [r.left + x / dpr, r.top + y / dpr];
    },
    // Whether a point with normal n faces the camera.
    facing(p, n) { B = basis(); return dot(n, sub(B.eye, p)) > 0; },
    centreClient() { const r = canvas.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; },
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
