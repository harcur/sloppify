// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

/**
 * The finished lamp, drawn with WebGL: every piece as glass of its real
 * thickness, glowing in its colour, with the lead lines as plain flat bands
 * over the seams, outside and in. Kept simple on purpose: no lighting to
 * speak of, just glow and a little shading so the shape reads. Optionally
 * the piece holder (jig, see jig.js) shows under the glass. Draws only
 * when asked, with the editor's camera.
 */

import { sub, dot, cross, norm, add, mul } from './shape.js';
import { PALETTE } from './tint.js';

const VS = `
attribute vec3 aP;
attribute vec3 aN;
attribute vec3 aC;
attribute float aK;
uniform vec3 uEye, uR, uU, uF;
uniform vec4 uProj;
uniform vec2 uDepth;
varying vec3 vP, vN, vC;
varying float vK;
void main() {
  vP = aP; vN = aN; vC = aC; vK = aK;
  vec3 v = aP - uEye;
  float z = dot(v, uF);
  gl_Position = vec4(uProj.x * dot(v, uR) + uProj.y * z, uProj.z * dot(v, uU), uDepth.x * z + uDepth.y, z);
}`;

const FS = `
precision highp float;
varying vec3 vP, vN, vC;
varying float vK;
uniform vec3 uEye;
uniform float uAlpha;
float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
void main() {
  vec3 V = normalize(uEye - vP), N = normalize(vN);
  float facing = abs(dot(N, V));
  vec3 col;
  if (vK > 2.5) {
    // The jig: matt plastic.
    col = vC * (0.35 + 0.65 * facing);
  } else if (vK > 0.5) {
    // Lead lines: dark, flat.
    col = vC * (0.6 + 0.4 * facing);
  } else {
    // Glass: glowing in its colour, a little uneven, as real glass is.
    float grain = 0.82 + 0.25 * noise(vP * vec3(0.05, 0.12, 0.05));
    col = vC * grain * (0.85 + 0.25 * facing);
  }
  gl_FragColor = vec4(pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2)), vK < 0.5 ? uAlpha : 1.0);
}`;

// The background: dark, lighter round the lamp, so the glow stands out.
const BG_VS = `
attribute vec2 aQ;
varying vec2 vQ;
void main() { vQ = aQ; gl_Position = vec4(aQ, 0.9999, 1.0); }`;
const BG_FS = `
precision highp float;
varying vec2 vQ;
uniform vec3 uHalo;
uniform vec2 uAspect;
void main() {
  vec2 d = (vQ - uHalo.xy) * uAspect;
  vec3 c = mix(vec3(0.07, 0.065, 0.06), vec3(0.02, 0.02, 0.02), smoothstep(0.1, 1.4, length(vQ)));
  c += vec3(0.35, 0.24, 0.12) * exp(-dot(d, d) / (uHalo.z * uHalo.z)) * 0.45;
  gl_FragColor = vec4(c, 1.0);
}`;

const NEAR = 10, FAR = 20000;

function compile(gl, vs, fs) {
  const mk = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
    return s;
  };
  const p = gl.createProgram();
  gl.attachShader(p, mk(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'link');
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, a.name); }
  return { p, u };
}

const lin = (hex) => [1, 3, 5].map((k) => (parseInt(hex.slice(k, k + 2), 16) / 255) ** 2.2);
const COLOUR = Object.fromEntries(PALETTE.map(([id, hex]) => [id, lin(hex)]));

// Ear clipping, for a simple polygon given counter-clockwise.
export function triangulate(P) {
  const n = P.length, idx = P.map((_, i) => i), out = [];
  const cr = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inTri = (p, a, b, c) => cr(a, b, p) >= 0 && cr(b, c, p) >= 0 && cr(c, a, p) >= 0;
  let guard = 0;
  while (idx.length > 3 && guard++ < n * n) {
    let cut = false;
    for (let k = 0; k < idx.length; k++) {
      const i0 = idx[(k + idx.length - 1) % idx.length], i1 = idx[k], i2 = idx[(k + 1) % idx.length];
      const a = P[i0], b = P[i1], c = P[i2];
      if (cr(a, b, c) <= 1e-9) continue;
      if (idx.some((j) => j !== i0 && j !== i1 && j !== i2 && inTri(P[j], a, b, c))) continue;
      out.push([i0, i1, i2]);
      idx.splice(k, 1);
      cut = true;
      break;
    }
    // Left with nothing convex (a polygon that isn't quite simple): fan the rest.
    if (!cut) { for (let k = 1; k < idx.length - 1; k++) out.push([idx[0], idx[k], idx[k + 1]]); return out; }
  }
  if (idx.length === 3) out.push([idx[0], idx[1], idx[2]]);
  return out;
}

// The faces of the glass (inner, outer) as offsets from the pieces' planes.
export function glassFaces(glass) {
  const t = glass.thickness || 0.5, ref = glass.ref;
  return ref === 'outer' ? [-t, 0] : ref === 'middle' ? [-t / 2, t / 2] : [0, t];
}

/**
 * The scene as one list of triangles: position, normal, colour (linear) and
 * kind (0 glass, 1 lead, 3 jig) per vertex.
 * mesh: { verts, faces }; pieces: the pattern's pieces (cut, frame, tint);
 * glass: { thickness, gap, ref }; jig: triangles [[a, b, c], ...] or null.
 */
export function buildScene(mesh, pieces, glass, jig = null) {
  const out = [];
  const push = (p, n, c, k) => out.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2], k);
  const tri = (a, b, c, na, nb, nc, col, k) => { push(a, na, col, k); push(b, nb, col, k); push(c, nc, col, k); };
  const [lo, hi] = glassFaces(glass);
  const clear = COLOUR.clear;

  // Lead lines: a flat band over every seam, outside and inside, and a flat
  // patch at every node so the bands meet cleanly.
  const V = mesh.verts, X = (i) => [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]];
  const seams = new Map(), vn = new Map();
  mesh.faces.forEach((f) => f.v.forEach((a, k) => {
    const b = f.v[(k + 1) % f.v.length], key = a < b ? `${a},${b}` : `${b},${a}`;
    const s = seams.get(key);
    if (s) s.n = add(s.n, f.n); else seams.set(key, { a, b, n: f.n });
    vn.set(a, add(vn.get(a) || [0, 0, 0], f.n));
  }));
  const half = (glass.gap || 0) / 2 + 1.6, lift = 0.25, lead = [0.03, 0.03, 0.03];
  // (With the jig showing, there are no lead lines yet: it's what holds the
  // pieces before they're soldered.)
  if (!jig) for (const s of seams.values()) {
    const m = norm(s.n), A = X(s.a), B = X(s.b), d = sub(B, A);
    if (dot(d, d) < 1e-6) continue;
    const side = mul(norm(cross(d, m)), half);
    for (const [o, g] of [[hi + lift, 1], [lo - lift, -1]]) {
      const up = mul(m, o), nn = mul(m, g);
      const a0 = add(add(A, up), side), a1 = sub(add(A, up), side), b0 = add(add(B, up), side), b1 = sub(add(B, up), side);
      tri(a0, b0, b1, nn, nn, nn, lead, 1);
      tri(a0, b1, a1, nn, nn, nn, lead, 1);
    }
  }
  if (!jig) for (const [i, n] of vn) {
    const m = norm(n), u = norm(cross(m, Math.abs(m[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), w = cross(m, u), P = X(i), K = 10;
    for (const [o, g] of [[hi + lift, 1], [lo - lift, -1]]) {
      const c = add(P, mul(m, o)), nn = mul(m, g);
      const ring = Array.from({ length: K }, (_, k) => add(c, add(mul(u, half * Math.cos((k / K) * Math.PI * 2)), mul(w, half * Math.sin((k / K) * Math.PI * 2)))));
      for (let k = 0; k < K; k++) tri(c, ring[k], ring[(k + 1) % K], nn, nn, nn, lead, 1);
    }
  }

  // The jig, in dark blue plastic, to stand out under the glass.
  if (jig) {
    const grey = [0.05, 0.12, 0.2];
    for (const [a, b, c] of jig) { const n = norm(cross(sub(b, a), sub(c, a))); tri(a, b, c, n, n, n, grey, 3); }
  }

  // Glass, last, so it can be drawn see-through over the rest.
  pieces.forEach((p) => {
    if (!p.cut || p.cut.length < 3) return;
    const { c, e1, e2, n } = p.frame, col = (p.tint && COLOUR[p.tint]) || clear;
    const at = (q, o) => [0, 1, 2].map((k) => c[k] + e1[k] * q[0] + e2[k] * q[1] + n[k] * o);
    const top = p.cut.map((q) => at(q, hi)), bot = p.cut.map((q) => at(q, lo)), m = mul(n, -1);
    for (const [a, b, d] of triangulate(p.cut)) {
      tri(top[a], top[b], top[d], n, n, n, col, 0);
      tri(bot[a], bot[d], bot[b], m, m, m, col, 0);
    }
    const k = p.cut.length;
    for (let i = 0; i < k; i++) {
      const j = (i + 1) % k, w = norm(cross(sub(top[j], top[i]), n));
      tri(bot[i], bot[j], top[j], w, w, w, col, 0);
      tri(bot[i], top[j], top[i], w, w, w, col, 0);
    }
  });

  return new Float32Array(out);
}

/** A renderer on canvas, or { ok: false } where WebGL isn't there. */
export function createRender(canvas) {
  let gl = null;
  try { gl = canvas.getContext('webgl2', { antialias: true }) || canvas.getContext('webgl', { antialias: true }); } catch { gl = null; }
  if (!gl) return { ok: false };
  let prog, bg, count = 0, split = 0, jig = false;
  try {
    prog = compile(gl, VS, FS);
    bg = compile(gl, BG_VS, BG_FS);
  } catch {
    return { ok: false };
  }
  const buf = gl.createBuffer(), quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
  const loc = (n) => gl.getAttribLocation(prog.p, n);
  const A = { P: loc('aP'), N: loc('aN'), C: loc('aC'), K: loc('aK') }, AQ = gl.getAttribLocation(bg.p, 'aQ');
  const api = {
    ok: true,
    setScene(data) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      count = data.length / 10;
      // Glass comes last: where it starts, and whether there's a jig to see through it to.
      split = count;
      for (let i = 0; i < count; i++) if (data[i * 10 + 9] === 0) { split = i; break; }
      jig = false;
      for (let i = 0; i < split && !jig; i++) jig = data[i * 10 + 9] === 3;
    },
    /** cam: { eye, r, u, f, focal, W, H, cx }; halo: [x, y, r] in clip space, round the lamp. */
    draw(cam, halo) {
      const { W, H } = cam;
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      gl.viewport(0, 0, W, H);
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(bg.p);
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      gl.enableVertexAttribArray(AQ);
      gl.vertexAttribPointer(AQ, 2, gl.FLOAT, false, 8, 0);
      gl.uniform3fv(bg.u.uHalo, halo);
      gl.uniform2fv(bg.u.uAspect, [W / H, 1]);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.disableVertexAttribArray(AQ);
      if (!count) return;
      gl.enable(gl.DEPTH_TEST);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.useProgram(prog.p);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      for (const [k, n, off] of [[A.P, 3, 0], [A.N, 3, 12], [A.C, 3, 24], [A.K, 1, 36]]) {
        if (k < 0) continue;
        gl.enableVertexAttribArray(k);
        gl.vertexAttribPointer(k, n, gl.FLOAT, false, 40, off);
      }
      const u = prog.u;
      gl.uniform3fv(u.uEye, cam.eye);
      gl.uniform3fv(u.uR, cam.r);
      gl.uniform3fv(u.uU, cam.u);
      gl.uniform3fv(u.uF, cam.f);
      // Screen x = cx + (v·r) focal / z, y = H/2 − (v·u) focal / z, as clip space.
      gl.uniform4fv(u.uProj, [(2 * cam.focal) / W, (2 * cam.cx) / W - 1, (2 * cam.focal) / H, 0]);
      gl.uniform2fv(u.uDepth, [(FAR + NEAR) / (FAR - NEAR), (-2 * FAR * NEAR) / (FAR - NEAR)]);
      gl.uniform1f(u.uAlpha, 1);
      gl.drawArrays(gl.TRIANGLES, 0, jig ? split : count);
      // With the jig showing, the glass over it is see-through.
      if (jig && split < count) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        gl.enable(gl.CULL_FACE);
        gl.uniform1f(u.uAlpha, 0.22);
        gl.drawArrays(gl.TRIANGLES, split, count - split);
        gl.disable(gl.CULL_FACE);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
      }
      for (const k of Object.values(A)) if (k >= 0) gl.disableVertexAttribArray(k);
    },
  };
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); api.ok = false; });
  return api;
}
