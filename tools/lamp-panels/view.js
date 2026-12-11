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
      warn: v('--danger'), sel: v('--tool'), line: v('--lp-wire'), text: v('--text'), bg: v('--lp-bg'),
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

  function polys() {
    const out = [];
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
      const n = o.face ? o.face.n : norm(cross(sub(o.pts[1], o.pts[0]), sub(o.pts[2], o.pts[0])));
      const front = dot(n, sub(B.eye, c)) > 0;
      return { ...o, sp, z: sp.reduce((a, q) => a + q[2], 0) / sp.length, front, lit: Math.abs(dot(n, light)), c };
    }).filter((o) => o.sp.every((q) => q[2] > 1));
    list.sort((a, b) => b.z - a.z);
    ctx.lineJoin = 'round';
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
    if (labels && mesh) {
      ctx.font = `${11 * dpr}px ui-monospace, Menlo, Consolas, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const o of list) {
        if (!o.front || !labels[o.i]) continue;
        const [x, y] = project(o.c);
        ctx.fillStyle = colors.glass;
        const tw = ctx.measureText(labels[o.i]).width + 4 * dpr;
        ctx.fillRect(x - tw / 2, y - 7 * dpr, tw, 14 * dpr);
        ctx.fillStyle = colors.text;
        ctx.fillText(labels[o.i], x, y);
      }
    }
    for (const ov of overlays) {
      ctx.beginPath();
      ov.pts.map(project).forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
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
