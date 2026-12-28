// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

/**
 * The finished lamp, drawn with WebGL: every piece as glass of its real
 * thickness, one even colour, with the lead lines as a black
 * band along every seam, on both faces, as wide as the gap and the foil
 * over the edges beside it. Kept simple on purpose: no lighting to speak of, just
 * glow and a hint of shading so the shape reads. Optionally the piece
 * holder (jig, see jig.js) shows on the glass. Draws only
 * when asked, with the editor's camera.
 */

import { sub, dot, cross, norm, add, mul } from './shape.js';
import { hexOf } from './tint.js';
import { offsetPolygon } from './pattern.js';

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
void main() {
  vec3 V = normalize(uEye - vP), N = normalize(vN);
  float facing = abs(dot(N, V));
  vec3 col;
  if (vK > 2.5) {
    // The jig: matt plastic.
    col = vC * (0.35 + 0.65 * facing);
  } else if (vK > 0.5) {
    // Solder: black, as it looks with the lamp lit.
    col = vC;
  } else {
    // Glass: one even colour, glowing; just a hint of its tilt.
    col = vC * (0.9 + 0.1 * facing);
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

// The bare shape, smooth: a fine grid of the surface with a normal at each
// point, lit from over the viewer's shoulder, with a little shine so bumps
// read. Its inside (seen through the openings) is darker.
const SURF_VS = `
attribute vec3 aP;
attribute vec3 aN;
attribute vec2 aT;
uniform vec3 uEye, uR, uU, uF;
uniform vec4 uProj;
uniform vec2 uDepth;
varying vec3 vP, vN;
varying vec2 vT;
void main() {
  vP = aP; vN = aN; vT = aT;
  vec3 v = aP - uEye;
  float z = dot(v, uF);
  gl_Position = vec4(uProj.x * dot(v, uR) + uProj.y * z, uProj.z * dot(v, uU), uDepth.x * z + uDepth.y, z);
}`;
const SURF_FS = `
precision highp float;
varying vec3 vP, vN;
varying vec2 vT;
uniform sampler2D uTint;
uniform vec3 uEye, uL, uFront, uBack;
void main() {
  vec3 V = normalize(uEye - vP), N = normalize(vN);
  float out_ = dot(N, V) >= 0.0 ? 1.0 : 0.0;
  if (out_ < 0.5) N = -N;
  float diff = max(dot(N, uL), 0.0);
  float spec = pow(max(dot(reflect(-uL, N), V), 0.0), 28.0) * 0.18 * out_;
  vec3 base = mix(uBack, uFront, out_);
  vec3 col = base * (0.42 + 0.58 * diff) + vec3(spec);
  // The pieces, tinted, on the outside (premultiplied).
  vec4 tint = texture2D(uTint, vT) * out_;
  gl_FragColor = vec4(pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2)) * (1.0 - tint.a) + tint.rgb, 1.0);
}`;

// Lines on that surface, a few pixels wide: each stretch a strip facing the
// viewer, moved a little towards them along the line of sight (which leaves
// it where it is on screen), so the depth test hides just what's behind
// something. aP is this end, aQ the other, aS which side (and which end).
const LINE_VS = `
attribute vec3 aP, aQ, aN;
attribute vec2 aS;
uniform vec3 uEye, uR, uU, uF;
uniform vec4 uProj;
uniform vec2 uDepth, uPx;
uniform float uWidth, uLift;
varying float vFront;
vec4 at(vec3 p) {
  vec3 v = p - uEye;
  v -= normalize(v) * uLift;
  float z = dot(v, uF);
  return vec4(uProj.x * dot(v, uR) + uProj.y * z, uProj.z * dot(v, uU), uDepth.x * z + uDepth.y, z);
}
void main() {
  vFront = dot(aN, uEye - aP);
  vec4 a = at(aP), b = at(aQ);
  vec2 d = (b.xy / b.w - a.xy / a.w) * uPx * aS.y;
  float l = length(d);
  d = l > 1e-6 ? d / l : vec2(1.0, 0.0);
  // (A little past each end too, so bends have no notch.)
  vec2 o = (vec2(-d.y, d.x) * aS.x - d * aS.y * 0.4) * uWidth * 0.5;
  a.xy += o / uPx * a.w;
  gl_Position = a;
}`;
const LINE_FS = `
precision highp float;
varying float vFront;
uniform vec3 uColour;
void main() {
  if (vFront < 0.0) discard;
  gl_FragColor = vec4(uColour, 1.0);
}`;
const LIFT = 1.5; // mm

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
const colourOf = (id) => lin(hexOf(id) || hexOf('clear'));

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
 * The lead lines as triangles [a, b, c, normal], `o` mm out from the pieces'
 * planes. Each piece has a band over its own edge, `foil` mm in from where
 * the glass is cut; a strip joins it to its neighbour's band, and where
 * lines meet a patch joins them all. Every part shares its corners with the
 * next, so there are no spikes or steps where pieces fold apart. Where the
 * cut gets wider from one neighbour to the next, the line widens gradually
 * along the edge (never narrower than the cut).
 */
export function leadSeams(mesh, pieces, gap, foil, o) {
  const V = mesh.verts, out = [], at = new Map();
  const vx = (i) => [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]];
  const edge = new Map();
  pieces.forEach((p, pi) => { const v = mesh.faces[p.face ?? pi].v; v.forEach((a, i) => edge.set(`${a},${v[(i + 1) % v.length]}`, [pi, i])); });
  const parts = pieces.map((p, pi) => {
    const v = mesh.faces[p.face ?? pi].v, n = v.length;
    if (!p.ref || p.ref.length !== n || n < 3) return null;
    // Long edges in steps, alike on both sides, for the width to change over.
    const poly = [], cut = [], first = [], count = [], shared = [];
    v.forEach((a, i) => {
      const b = v[(i + 1) % n], A = p.ref[i], B = p.ref[(i + 1) % n], two = edge.has(`${b},${a}`);
      const l = Math.hypot(...sub(vx(a), vx(b))), m = Math.max(1, Math.min(16, Math.ceil(l / 5)));
      first.push(poly.length); count.push(m);
      for (let k = 0; k < m; k++) {
        poly.push([A[0] + ((B[0] - A[0]) * k) / m, A[1] + ((B[1] - A[1]) * k) / m]);
        cut.push(p.insets[i]); shared.push(two);
      }
    });
    const N = poly.length, wide = cut.slice(), len = [], dir = [];
    poly.forEach((q, i) => { const r = poly[(i + 1) % N], l = Math.hypot(r[0] - q[0], r[1] - q[1]) || 1e-9; len.push(l); dir.push([(r[0] - q[0]) / l, (r[1] - q[1]) / l]); });
    const run = (i, j) => shared[i] && shared[j] && dir[i][0] * dir[j][0] + dir[i][1] * dir[j][1] > 0.8;
    const ease = (i, j) => { if (run(i, j)) wide[j] = Math.max(wide[j], wide[i] - 0.05 * (len[i] + len[j])); };
    for (let r = 0; r < 2; r++) {
      for (let i = 0; i < N; i++) ease(i, (i + 1) % N);
      for (let i = N - 1; i >= 0; i--) ease((i + 1) % N, i);
    }
    const mid = poly.reduce((a, q) => [a[0] + q[0] / N, a[1] + q[1] / N], [0, 0]);
    const lip = offsetPolygon(poly, cut.map((d) => Math.max(0, d - 0.45 * gap))) || poly;
    const inner = offsetPolygon(poly, wide.map((d) => d + foil)) || poly.map(() => mid);
    const { c, e1, e2, n: nn } = p.frame;
    const to3 = (q) => [0, 1, 2].map((k) => c[k] + e1[k] * q[0] + e2[k] * q[1] + nn[k] * o);
    return { v, first, count, n: nn, L: lip.map(to3), I: inner.map(to3) };
  });
  const quad = (a, b, c, d, n) => { out.push([a, b, c, n], [a, c, d, n]); };
  parts.forEach((P, pi) => {
    if (!P) return;
    const N = P.L.length;
    for (let i = 0; i < N; i++) { const j = (i + 1) % N; quad(P.L[i], P.L[j], P.I[j], P.I[i], P.n); }
    P.v.forEach((a, i) => {
      if (!at.has(a)) at.set(a, []);
      at.get(a).push([pi, i]);
      const t = edge.get(`${P.v[(i + 1) % P.v.length]},${a}`), Q = t && parts[t[0]];
      if (!Q || t[0] <= pi) return;
      const n = norm(add(P.n, Q.n)), m = P.count[i], M = Q.L.length;
      for (let k = 0; k < m; k++) {
        const s = P.first[i] + k, r = Q.first[t[1]] + m - 1 - k;
        quad(P.L[s], P.L[(s + 1) % N], Q.L[r], Q.L[(r + 1) % M], n);
      }
    });
  });
  // Where three or more pieces meet, the space between their corners.
  for (const [a, ring] of at) {
    if (ring.length < 3) continue;
    const before = ([pi, i]) => { const v = parts[pi].v; return edge.get(`${a},${v[(i + v.length - 1) % v.length]}`); };
    const start = ring.find((r) => !before(r)) || ring[0], pts = [];
    let cur = start, n = [0, 0, 0];
    for (let g = 0; g < ring.length && cur; g++) {
      const P = parts[cur[0]];
      pts.push(P.L[P.first[cur[1]]]);
      n = add(n, P.n);
      // (Round the node the same way each time: over the line that comes in
      // to it here, or the one that leaves.)
      const next = edge.get(`${P.v[(cur[1] + 1) % P.v.length]},${a}`);
      if (!next) break;
      const Q = parts[next[0]];
      cur = Q ? [next[0], (next[1] + 1) % Q.v.length] : null;
      if (cur && cur[0] === start[0] && cur[1] === start[1]) break;
    }
    n = norm(n);
    for (let k = 1; k + 1 < pts.length; k++) out.push([pts[0], pts[k], pts[k + 1], n]);
  }
  return out;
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
  
  // Lead lines: seams joined up over the whole lamp (leadSeams), on both
  // faces; and the glass's own edges black, so the gap between pieces is
  // filled whichever way it's seen. (With the jig showing, there are no lead
  // lines yet: it's what holds the pieces before they're soldered.)
  const foil = glass.foil ?? 1.6, lift = 0.15, black = [0, 0, 0];
  if (!jig) {
    for (const [o, side] of [[hi + lift, 1], [lo - lift, -1]]) {
      for (const [a, b, c, n] of leadSeams(mesh, pieces, glass.gap ?? 1, foil, o)) {
        const m = side > 0 ? n : mul(n, -1);
        tri(a, b, c, m, m, m, black, 1);
      }
    }
  }
  if (!jig) pieces.forEach((p) => {
    const { c, e1, e2, n } = p.frame;
    const at = (q, o) => [0, 1, 2].map((k) => c[k] + e1[k] * q[0] + e2[k] * q[1] + n[k] * o);
    if (p.cut && p.cut.length >= 3) {
      const top = p.cut.map((q) => at(q, hi)), bot = p.cut.map((q) => at(q, lo)), k = p.cut.length;
      for (let i = 0; i < k; i++) {
        const j = (i + 1) % k, w = norm(cross(sub(top[j], top[i]), n));
        tri(bot[i], bot[j], top[j], w, w, w, black, 1);
        tri(bot[i], top[j], top[i], w, w, w, black, 1);
      }
    }
  });

  // The jig, in dark blue plastic, to stand out under the glass.
  if (jig) {
    const grey = [0.05, 0.12, 0.2];
    for (const [a, b, c] of jig) { const n = norm(cross(sub(b, a), sub(c, a))); tri(a, b, c, n, n, n, grey, 3); }
  }

  // Glass, last, so it can be drawn see-through over the jig.
  pieces.forEach((p) => {
    if (!p.cut || p.cut.length < 3) return;
    const { c, e1, e2, n } = p.frame, col = colourOf(p.tint || 'clear');
    const at = (q, o) => [0, 1, 2].map((k) => c[k] + e1[k] * q[0] + e2[k] * q[1] + n[k] * o);
    const top = p.cut.map((q) => at(q, hi)), bot = p.cut.map((q) => at(q, lo)), m = mul(n, -1);
    for (const [a, b, d] of triangulate(p.cut)) {
      tri(top[a], top[b], top[d], n, n, n, col, 0);
      tri(bot[a], bot[d], bot[b], m, m, m, col, 0);
    }
    // Its edges are glass only with the jig showing; otherwise they're
    // under the lead (above).
    const k = jig ? p.cut.length : 0;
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
  let prog, bg, sp, lp, count = 0, split = 0, jig = false, surfN = 0;
  try {
    prog = compile(gl, VS, FS);
    bg = compile(gl, BG_VS, BG_FS);
    sp = compile(gl, SURF_VS, SURF_FS);
    lp = compile(gl, LINE_VS, LINE_FS);
  } catch {
    return { ok: false };
  }
  const buf = gl.createBuffer(), quad = gl.createBuffer(), sbuf = gl.createBuffer(), sidx = gl.createBuffer(), lbuf = gl.createBuffer(), tex = gl.createTexture();
  let lineCount = 0;
  const setCam = (u, cam) => {
    gl.uniform3fv(u.uEye, cam.eye);
    gl.uniform3fv(u.uR, cam.r);
    gl.uniform3fv(u.uU, cam.u);
    gl.uniform3fv(u.uF, cam.f);
    // Screen x = cx + (v·r) focal / z, y = H/2 − (v·u) focal / z, as clip space.
    gl.uniform4fv(u.uProj, [(2 * cam.focal) / cam.W, (2 * cam.cx) / cam.W - 1, (2 * cam.focal) / cam.H, 0]);
    const { near = NEAR, far = FAR } = cam;
    gl.uniform2fv(u.uDepth, [(far + near) / (far - near), (-2 * far * near) / (far - near)]);
  };
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
  const loc = (n) => gl.getAttribLocation(prog.p, n);
  const A = { P: loc('aP'), N: loc('aN'), C: loc('aC'), K: loc('aK') }, AQ = gl.getAttribLocation(bg.p, 'aQ');
  // The pieces' tint on the bare shape: none until setTint.
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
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
      setCam(u, cam);
      gl.uniform1f(u.uAlpha, 1);
      gl.drawArrays(gl.TRIANGLES, 0, jig ? split : count);
      // The glass is opaque (seeing the far side through it looked wrong);
      // with the jig showing, it's nearly clear over it: its inner faces go
      // first, then the outer ones over them.
      if (jig && split < count) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        gl.enable(gl.CULL_FACE);
        gl.uniform1f(u.uAlpha, 0.22);
        for (const face of [gl.FRONT, gl.BACK]) {
          gl.cullFace(face);
          gl.drawArrays(gl.TRIANGLES, split, count - split);
        }
        gl.disable(gl.CULL_FACE);
        gl.depthMask(true);
        gl.disable(gl.BLEND);
      }
      for (const k of Object.values(A)) if (k >= 0) gl.disableVertexAttribArray(k);
    },
    /** The bare shape: { data (x y z nx ny nz, then how far round and down, 0 to 1, per point), index (Uint16 triangles) }. */
    setSurface({ data, index }) {
      gl.bindBuffer(gl.ARRAY_BUFFER, sbuf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, sidx);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.DYNAMIC_DRAW);
      surfN = index.length;
    },
    /** Tints the bare shape with a canvas: across it is round the lamp, down it is down the profile. */
    setTint(image) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    },
    /** Lines on the bare shape: each { pts, n } (points, and the shape's normal at each). */
    setLines(lines) {
      // (Each line's corners are kept with it: a drag changes only a few.)
      const parts = lines.map(cornersOf), total = parts.reduce((a, p) => a + p.length, 0), data = new Float32Array(total);
      let o = 0;
      for (const p of parts) { data.set(p, o); o += p.length; }
      gl.bindBuffer(gl.ARRAY_BUFFER, lbuf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      lineCount = total / 11;
    },
    /** Draws the lines over the shape just drawn, hidden behind it by depth; width in pixels, colour sRGB. */
    drawLines(cam, colour, width) {
      if (!lineCount) return;
      gl.useProgram(lp.p);
      setCam(lp.u, cam);
      gl.uniform2fv(lp.u.uPx, [cam.W / 2, cam.H / 2]);
      gl.uniform1f(lp.u.uWidth, width);
      gl.uniform1f(lp.u.uLift, LIFT);
      gl.uniform3fv(lp.u.uColour, colour);
      gl.bindBuffer(gl.ARRAY_BUFFER, lbuf);
      const at = [['aP', 3, 0], ['aQ', 3, 12], ['aN', 3, 24], ['aS', 2, 36]].map(([name, n, off]) => {
        const k = gl.getAttribLocation(lp.p, name);
        gl.enableVertexAttribArray(k);
        gl.vertexAttribPointer(k, n, gl.FLOAT, false, 44, off);
        return k;
      });
      gl.drawArrays(gl.TRIANGLES, 0, lineCount);
      for (const k of at) gl.disableVertexAttribArray(k);
    },
    /** Draws the bare shape over bg; colours are sRGB [r, g, b] 0..1, light a unit vector. */
    drawSurface(cam, { bg, front, back, light }) {
      const { W, H } = cam;
      if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      gl.viewport(0, 0, W, H);
      gl.clearColor(bg[0], bg[1], bg[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      if (!surfN) return;
      gl.enable(gl.DEPTH_TEST);
      gl.useProgram(sp.p);
      setCam(sp.u, cam);
      const L = (c) => c.map((x) => x ** 2.2);
      gl.uniform3fv(sp.u.uL, light);
      gl.uniform3fv(sp.u.uFront, L(front));
      gl.uniform3fv(sp.u.uBack, L(back));
      gl.bindBuffer(gl.ARRAY_BUFFER, sbuf);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, sidx);
      const aP = gl.getAttribLocation(sp.p, 'aP'), aN = gl.getAttribLocation(sp.p, 'aN'), aT = gl.getAttribLocation(sp.p, 'aT');
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(sp.u.uTint, 0);
      gl.enableVertexAttribArray(aP);
      gl.vertexAttribPointer(aP, 3, gl.FLOAT, false, 32, 0);
      gl.enableVertexAttribArray(aN);
      gl.vertexAttribPointer(aN, 3, gl.FLOAT, false, 32, 12);
      gl.enableVertexAttribArray(aT);
      gl.vertexAttribPointer(aT, 2, gl.FLOAT, false, 32, 24);
      gl.drawElements(gl.TRIANGLES, surfN, gl.UNSIGNED_SHORT, 0);
      gl.disableVertexAttribArray(aP);
      gl.disableVertexAttribArray(aN);
      gl.disableVertexAttribArray(aT);
    },
  };
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); api.ok = false; });
  return api;
}

// A line's two triangles per stretch, for setLines: 11 numbers a corner.
const CORNERS = new WeakMap(), SIDES = [[1, 1], [1, -1], [-1, 1], [-1, 1], [1, -1], [-1, -1]];
function cornersOf(line) {
  let data = CORNERS.get(line);
  if (data) return data;
  const { pts, n } = line;
  data = new Float32Array(Math.max(0, pts.length - 1) * 66);
  let o = 0;
  for (let k = 0; k + 1 < pts.length; k++) for (const [end, side] of SIDES) {
    const [p, q, m] = end > 0 ? [pts[k], pts[k + 1], n[k]] : [pts[k + 1], pts[k], n[k + 1]];
    for (let d = 0; d < 3; d++) { data[o + d] = p[d]; data[o + 3 + d] = q[d]; data[o + 6 + d] = m[d]; }
    data[o + 9] = side;
    data[o + 10] = end;
    o += 11;
  }
  CORNERS.set(line, data);
  return data;
}

/**
 * The bare shape as a fine grid for setSurface: nu points round, nv + 1 up,
 * each with its outward normal (from its neighbours, so sculpted bumps
 * shade smoothly).
 */
export function surfaceData(shape, nu = 192, nv = 96) {
  const TAU = Math.PI * 2, n1 = nu + 1, P = new Array(n1 * (nv + 1));
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) P[j * n1 + i] = i === nu ? P[j * n1] : shape.point((i * TAU) / nu, j / nv);
  // Outward: checked against the shape's own normal half way up.
  const mid = Math.round(nv / 2), ref = shape.frame(0, mid / nv).n;
  const nAt = (i, j) => {
    const a = P[j * n1 + ((i + 1) % nu)], b = P[j * n1 + ((i - 1 + nu) % nu)];
    const c = P[Math.min(nv, j + 1) * n1 + i], d = P[Math.max(0, j - 1) * n1 + i];
    return cross(sub(a, b), sub(c, d));
  };
  const flip = dot(nAt(0, mid), ref) < 0 ? -1 : 1;
  const data = new Float32Array(n1 * (nv + 1) * 8);
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
    const p = P[j * n1 + i], n = nAt(i % nu, j), l = Math.hypot(...n) || 1, o = (j * n1 + i) * 8;
    data[o] = p[0]; data[o + 1] = p[1]; data[o + 2] = p[2];
    data[o + 3] = (flip * n[0]) / l; data[o + 4] = (flip * n[1]) / l; data[o + 5] = (flip * n[2]) / l;
    data[o + 6] = i / nu; data[o + 7] = j / nv;
  }
  const index = new Uint16Array(nu * nv * 6);
  let k = 0;
  for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
    const a = j * n1 + i, b = a + 1, c = a + n1, d = c + 1;
    index[k++] = a; index[k++] = b; index[k++] = d; index[k++] = a; index[k++] = d; index[k++] = c;
  }
  return { data, index };
}
