// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

/**
 * The finished lamp, drawn with WebGL: every piece as glass of its real
 * thickness and colour, a rounded, shiny solder bead along every seam (as
 * in copper foil work), and a bulb inside. Lit, the room goes dark and the
 * glass glows with the light coming through it; unlit, it's seen in a
 * bright studio. Draws only when asked, with the editor's camera.
 *
 * The shading is the usual physically based set, written here from the
 * published formulas: Schlick's Fresnel approximation (1994), the GGX
 * microfacet distribution (Walter et al. 2007), and Krzysztof Narkowicz's
 * fit of the ACES filmic tone curve (2015, public domain). Hammered glass
 * is value noise bending the surface normal.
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
  // Perspective depth between NEAR and FAR (mm from the eye).
  gl_Position = vec4(uProj.x * dot(v, uR) + uProj.y * z, uProj.z * dot(v, uU), uDepth.x * z + uDepth.y, z);
}`;

const FS = `
precision highp float;
varying vec3 vP, vN, vC;
varying float vK;
uniform vec3 uEye, uBulb;
uniform float uLit, uBulbPow, uScale;
uniform vec3 uSolder;
uniform float uRough;

float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
// A studio: a floor-to-sky gradient, a big soft key light and a strip light.
vec3 studio(vec3 d) {
  vec3 c = mix(vec3(0.16, 0.15, 0.14), vec3(0.9, 0.92, 0.95), smoothstep(-0.35, 0.7, d.y));
  c += 2.4 * vec3(1.0, 0.96, 0.9) * smoothstep(0.78, 0.95, dot(d, normalize(vec3(-0.55, 0.65, 0.55))));
  c += 1.6 * smoothstep(0.93, 0.985, dot(d, normalize(vec3(0.75, 0.25, -0.6))));
  return c * mix(1.0, 0.05, uLit);
}
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }

void main() {
  vec3 V = normalize(uEye - vP);
  vec3 N = normalize(vN);
  vec3 col;
  if (vK > 1.5) {
    // The bulb.
    col = vec3(1.0, 0.82, 0.55) * mix(1.5, 12.0, uLit);
  } else if (vK > 0.5) {
    // Solder: a metal, so its reflection takes its colour.
    if (dot(N, V) < 0.0) N = -N;
    float nv = max(dot(N, V), 0.0);
    vec3 R = reflect(-V, N);
    vec3 F = uSolder + (1.0 - uSolder) * pow(1.0 - nv, 5.0);
    vec3 env = mix(studio(R), studio(N) * 0.6, uRough);
    // The bulb, as a light: GGX highlight on whatever faces it.
    vec3 L = uBulb - vP; float dl = length(L); L /= dl;
    vec3 H = normalize(L + V);
    float a2 = uRough * uRough * uRough * uRough, nh = max(dot(N, H), 0.0);
    float D = a2 / (3.14159 * pow(nh * nh * (a2 - 1.0) + 1.0, 2.0));
    float nl = max(dot(N, L), 0.0);
    vec3 bulb = uLit * uBulbPow * nl / (dl * dl) * (F * D * 0.25 + uSolder * 0.15);
    col = F * env + bulb;
  } else {
    // Glass: hammered, so the normal wanders a little.
    vec3 q = vP * uScale;
    vec3 b = vec3(noise(q), noise(q + 31.7), noise(q + 67.1)) - 0.5;
    b += 0.5 * (vec3(noise(q * 2.7 + 5.1), noise(q * 2.7 + 41.3), noise(q * 2.7 + 83.9)) - 0.5);
    vec3 Nh = normalize(N + 0.16 * (b - N * dot(b, N)));
    float side = dot(Nh, V) < 0.0 ? -1.0 : 1.0;
    vec3 Ns = Nh * side;
    float nv = max(dot(Ns, V), 0.0);
    float F = 0.04 + 0.96 * pow(1.0 - nv, 5.0);
    vec3 spec = studio(reflect(-V, Ns)) * F;
    // Light from the bulb through the glass, scattered by it, whichever
    // side it's seen from.
    vec3 L = vP - uBulb; float dl = length(L); L /= dl;
    float through = uBulbPow * abs(dot(N, L)) / (dl * dl);
    // Streaks and density in the glass: slow, stretched noise.
    vec3 sq = vP * vec3(0.045, 0.12, 0.045);
    float grain = 0.6 + 0.55 * noise(sq) + 0.15 * noise(q * 0.9);
    vec3 glow = (vC * vC * 0.9 + vC * 0.1) * through * grain;
    // Daylight through it: the studio behind, softly.
    vec3 day = vC * (0.3 + 0.45 * studio(-Ns).g + 0.35 * max(dot(Ns, normalize(vec3(-0.55, 0.65, 0.55))), 0.0)) * (0.85 + 0.25 * noise(sq));
    col = mix(day, glow, uLit) * (1.0 - F) + spec;
  }
  gl_FragColor = vec4(pow(aces(col), vec3(1.0 / 2.2)), 1.0);
}`;

// The background: a backdrop that darkens to the corners, with a halo round
// the bulb when it's lit.
const BG_VS = `
attribute vec2 aQ;
varying vec2 vQ;
void main() { vQ = aQ; gl_Position = vec4(aQ, 0.9999, 1.0); }`;
const BG_FS = `
precision highp float;
varying vec2 vQ;
uniform float uLit;
uniform vec3 uHalo;
uniform vec2 uAspect;
void main() {
  float r = length(vQ * vec2(1.0, 0.8));
  vec3 day = mix(vec3(0.93, 0.93, 0.92), vec3(0.72, 0.72, 0.71), smoothstep(0.2, 1.4, r));
  vec3 night = mix(vec3(0.085, 0.075, 0.065), vec3(0.02, 0.018, 0.016), smoothstep(0.1, 1.3, r));
  vec2 d = (vQ - uHalo.xy) * uAspect;
  night += vec3(0.55, 0.36, 0.16) * exp(-dot(d, d) / (uHalo.z * uHalo.z)) * 0.5;
  gl_FragColor = vec4(mix(day, night, uLit), 1.0);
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

/**
 * The scene as one list of triangles: position, normal, colour (linear) and
 * kind (0 glass, 1 solder, 2 bulb) per vertex.
 * mesh: { verts, faces }; pieces: the pattern's pieces (cut, frame, tint);
 * glass: { thickness, gap, ref }; bulb: [x, y, z].
 */
export function buildScene(mesh, pieces, glass, bulb) {
  const out = [];
  const push = (p, n, c, k) => out.push(p[0], p[1], p[2], n[0], n[1], n[2], c[0], c[1], c[2], k);
  const tri = (a, b, c, na, nb, nc, col, k) => { push(a, na, col, k); push(b, nb, col, k); push(c, nc, col, k); };
  const t = glass.thickness || 0.5, ref = glass.ref;
  const [lo, hi] = ref === 'outer' ? [-t, 0] : ref === 'middle' ? [-t / 2, t / 2] : [0, t];
  const clear = COLOUR.clear;

  // Glass.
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

  // Solder: a bead along every seam, centred in the glass, standing a
  // little proud of both faces, rounded; and a blob at every node so the
  // beads meet smoothly.
  const V = mesh.verts, X = (i) => [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]];
  const seams = new Map(), vn = new Map();
  mesh.faces.forEach((f) => {
    f.v.forEach((a, k) => {
      const b = f.v[(k + 1) % f.v.length], key = a < b ? `${a},${b}` : `${b},${a}`;
      const s = seams.get(key);
      if (s) s.n = add(s.n, f.n); else seams.set(key, { a, b, n: f.n });
      vn.set(a, add(vn.get(a) || [0, 0, 0], f.n));
    });
  });
  const mid = (lo + hi) / 2, rw = (glass.gap || 0) / 2 + 2.2, rh = t / 2 + 1.1;
  const S = 10, solder = [1, 1, 1];
  for (const s of seams.values()) {
    const m = norm(s.n), A = add(X(s.a), mul(m, mid)), B = add(X(s.b), mul(m, mid));
    const d = sub(B, A);
    if (dot(d, d) < 1e-6) continue;
    const side = norm(cross(d, m)), up = norm(cross(side, d));
    const ring = (P) => Array.from({ length: S }, (_, i) => {
      const a = (i / S) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      return { p: add(P, add(mul(side, ca * rw), mul(up, sa * rh))), n: norm(add(mul(side, ca / rw), mul(up, sa / rh))) };
    });
    const r0 = ring(A), r1 = ring(B);
    for (let i = 0; i < S; i++) {
      const j = (i + 1) % S;
      tri(r0[i].p, r0[j].p, r1[j].p, r0[i].n, r0[j].n, r1[j].n, solder, 1);
      tri(r0[i].p, r1[j].p, r1[i].p, r0[i].n, r1[j].n, r1[i].n, solder, 1);
    }
  }
  const blob = (P, up, rx, ry, kind, col, seg = 8, rings = 6) => {
    const a = Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const u = norm(cross(up, a)), v = cross(up, u);
    const pt = (i, j) => {
      const th = (i / seg) * Math.PI * 2, ph = (j / rings) * Math.PI - Math.PI / 2;
      const x = Math.cos(ph) * Math.cos(th), y = Math.cos(ph) * Math.sin(th), z = Math.sin(ph);
      return {
        p: add(P, add(add(mul(u, x * rx), mul(v, y * rx)), mul(up, z * ry))),
        n: norm(add(add(mul(u, x / rx), mul(v, y / rx)), mul(up, z / ry))),
      };
    };
    for (let j = 0; j < rings; j++) for (let i = 0; i < seg; i++) {
      const p00 = pt(i, j), p10 = pt(i + 1, j), p01 = pt(i, j + 1), p11 = pt(i + 1, j + 1);
      tri(p00.p, p10.p, p11.p, p00.n, p10.n, p11.n, col, kind);
      tri(p00.p, p11.p, p01.p, p00.n, p11.n, p01.n, col, kind);
    }
  };
  for (const [i, n] of vn) { const m = norm(n); blob(add(X(i), mul(m, mid)), m, rw, rh, 1, solder); }
  if (bulb) blob(bulb, [0, 1, 0], 14, 18, 2, [1, 1, 1], 16, 10);
  return new Float32Array(out);
}

/** A renderer on canvas, or { ok: false } where WebGL isn't there. */
export function createRender(canvas) {
  let gl = null;
  try { gl = canvas.getContext('webgl2', { antialias: true }) || canvas.getContext('webgl', { antialias: true }); } catch { gl = null; }
  if (!gl) return { ok: false };
  let prog, bg, buf, quad, count = 0, scale = 1;
  try {
    prog = compile(gl, VS, FS);
    bg = compile(gl, BG_VS, BG_FS);
  } catch {
    return { ok: false };
  }
  buf = gl.createBuffer();
  quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
  const loc = (n) => gl.getAttribLocation(prog.p, n);
  const A = { P: loc('aP'), N: loc('aN'), C: loc('aC'), K: loc('aK') }, AQ = gl.getAttribLocation(bg.p, 'aQ');
  const api = {
    ok: true,
    lost: false,
    setScene(data, size) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      count = data.length / 10;
      // Hammered texture: bumps about 2.5 mm across, whatever the lamp's size.
      scale = 1 / 2.5;
      api.size = size;
    },
    /** cam: { eye, r, u, f, focal, W, H, cx }; look: { lit, solder: [r, g, b], rough, bulb: [x, y, z], halo: [x, y, r] }. */
    draw(cam, look) {
      const { W, H } = cam;
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      gl.viewport(0, 0, W, H);
      gl.disable(gl.DEPTH_TEST);
      gl.useProgram(bg.p);
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      gl.enableVertexAttribArray(AQ);
      gl.vertexAttribPointer(AQ, 2, gl.FLOAT, false, 8, 0);
      gl.uniform1f(bg.u.uLit, look.lit ? 1 : 0);
      gl.uniform3fv(bg.u.uHalo, look.halo || [0, 0, 0.5]);
      gl.uniform2fv(bg.u.uAspect, [W / H, 1]);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.disableVertexAttribArray(AQ);
      if (!count) return;
      gl.enable(gl.DEPTH_TEST);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.useProgram(prog.p);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      const st = 40;
      for (const [k, n, off] of [[A.P, 3, 0], [A.N, 3, 12], [A.C, 3, 24], [A.K, 1, 36]]) {
        if (k < 0) continue;
        gl.enableVertexAttribArray(k);
        gl.vertexAttribPointer(k, n, gl.FLOAT, false, st, off);
      }
      const u = prog.u;
      gl.uniform3fv(u.uEye, cam.eye);
      gl.uniform3fv(u.uR, cam.r);
      gl.uniform3fv(u.uU, cam.u);
      gl.uniform3fv(u.uF, cam.f);
      // Screen x = cx + (v·r) focal / z, y = H/2 − (v·u) focal / z, as clip space.
      gl.uniform4fv(u.uProj, [(2 * cam.focal) / W, (2 * cam.cx) / W - 1, (2 * cam.focal) / H, 0]);
      gl.uniform2fv(u.uDepth, [(FAR + NEAR) / (FAR - NEAR), (-2 * FAR * NEAR) / (FAR - NEAR)]);
      gl.uniform3fv(u.uBulb, look.bulb);
      gl.uniform1f(u.uLit, look.lit ? 1 : 0);
      gl.uniform1f(u.uBulbPow, look.power);
      gl.uniform1f(u.uScale, scale);
      gl.uniform3fv(u.uSolder, look.solder);
      gl.uniform1f(u.uRough, look.rough);
      gl.drawArrays(gl.TRIANGLES, 0, count);
      for (const k of Object.values(A)) if (k >= 0) gl.disableVertexAttribArray(k);
    },
  };
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); api.ok = false; api.lost = true; });
  return api;
}
