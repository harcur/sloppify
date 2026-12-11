// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

// Turns stamped panels and seed points into a polygon mesh of flat panels
// that meet edge to edge.
//
// 1. Label a fine (th, t) grid over the shape: cells inside a stamped panel
//    belong to it, every other cell to its nearest seed point.
// 2. Clean the labels until every label is one simply connected region:
//    stray pieces become their own panel (filling gaps) or join a neighbour,
//    strips hugging a stamped panel join it, and a panel touching two
//    stamped edges is cut between them (two fixed edges can't share a plane).
// 3. Trace each region's outline. Corners where three or more regions meet
//    (or a region meets the rim) become shared vertices, as do the corners
//    of stamped panels and the bends of curved boundaries, so neighbouring
//    panels always share their edges.
// 4. Move the vertices until every panel is flat: each panel pulls its
//    vertices onto its best-fit plane, stamped panels pull theirs onto the
//    stamped outline, and a weak spring keeps vertices near the surface.
//    Panels that still can't be flat are cut along a diagonal.
// With symmetry every step treats symmetric copies alike, so copies come out
// exactly congruent.
// No DOM access, so it runs in the worker and under Node.

import { TAU, dot, sub, add, mul, dist, norm, inPolygon, polyEdgeDistance } from './shape.js';

export function gridSize(shape, res, sym = 1) {
  const step = 2 * Math.max(1, sym);
  let W = Math.ceil((TAU * shape.maxR) / res / step) * step;
  let H = Math.max(4, Math.ceil(shape.L / res));
  return { W, H };
}

export function newell(V, ids) {
  let nx = 0, ny = 0, nz = 0, cx = 0, cy = 0, cz = 0;
  const k = ids.length;
  for (let i = 0; i < k; i++) {
    const a = ids[i] * 3, b = ids[(i + 1) % k] * 3;
    nx += (V[a + 1] - V[b + 1]) * (V[a + 2] + V[b + 2]);
    ny += (V[a + 2] - V[b + 2]) * (V[a] + V[b]);
    nz += (V[a] - V[b]) * (V[a + 1] + V[b + 1]);
    cx += V[a]; cy += V[a + 1]; cz += V[a + 2];
  }
  const l = Math.hypot(nx, ny, nz) || 1;
  return { n: [nx / l, ny / l, nz / l], c: [cx / k, cy / k, cz / k], area: l / 2 };
}

// Nearest point to x on a stamped panel's outline, in 3D.
function onOutline(B, x) {
  const d = sub(x, B.c);
  const u = dot(d, B.e1), w = dot(d, B.e2);
  let best = null, bd = Infinity;
  const poly = B.poly;
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i], [bx, by] = poly[(i + 1) % poly.length];
    const dx = bx - ax, dy = by - ay;
    const s = Math.max(0, Math.min(1, ((u - ax) * dx + (w - ay) * dy) / (dx * dx + dy * dy || 1)));
    const px = ax + dx * s, py = ay + dy * s;
    const dd = (px - u) ** 2 + (py - w) ** 2;
    if (dd < bd) { bd = dd; best = [px, py]; }
  }
  return add(B.c, add(mul(B.e1, best[0]), mul(B.e2, best[1])));
}

/**
 * shape: from buildShape. panels: from buildPanel. seeds: [{th, t}].
 * opts.res: grid cell size in mm. opts.minArea: smallest stray region (mm²)
 * that becomes its own panel instead of joining a neighbour. opts.sym: symmetry
 * count, so the grid lines up with the symmetry.
 */
export function panelize(shape, panels, seeds, opts = {}) {
  const res = opts.res ?? 6;
  const minArea = opts.minArea ?? (res * 4) ** 2;
  const { W, H } = gridSize(shape, res, opts.sym);
  const N = W * H;
  const nd = panels.length, ns = seeds.length;
  const P = new Float64Array(N * 3), NR = new Float64Array(N * 3), area = new Float64Array(N);
  for (let j = 0; j < H; j++) {
    const t = (j + 0.5) / H;
    for (let i = 0; i < W; i++) {
      const th = ((i + 0.5) * TAU) / W, c = j * W + i;
      const f = shape.frame(th, t);
      P.set(f.p, c * 3); NR.set(f.n, c * 3);
      area[c] = ((TAU * shape.radius(th, t)) / W) * (shape.L / H);
    }
  }
  const cellP = (c) => [P[c * 3], P[c * 3 + 1], P[c * 3 + 2]];
  const cellN = (c) => [NR[c * 3], NR[c * 3 + 1], NR[c * 3 + 2]];
  const cellOf = (th, t) => {
    const i = ((Math.floor((th / TAU) * W) % W) + W) % W;
    const j = Math.min(H - 1, Math.max(0, Math.floor(t * H)));
    return j * W + i;
  };

  let symmetric = null;
  // With symmetry, cells exactly halfway between two seeds would be decided
  // by rounding, differently in each sector. When every seed and panel has its
  // symmetric twins, label one sector and copy it to the others instead.
  function symmetrize() {
    const n = Math.max(1, opts.sym | 0), mirror = !!opts.mirror;
    if ((n < 2 && !mirror) || W % (2 * n)) return;
    symmetric = false;
    const items = [...panels.map((B) => [B.th, B.t]), ...seeds.map((q) => [q.th, q.t])];
    const buckets = new Map();
    items.forEach(([, t], i) => { const b = Math.round(t * 1e3); if (!buckets.has(b)) buckets.set(b, []); buckets.get(b).push(i); });
    const find = (th, t) => {
      const b = Math.round(t * 1e3);
      for (let x = b - 1; x <= b + 1; x++) for (const i of buckets.get(x) || []) {
        if (Math.abs(items[i][1] - t) < 2e-5 && Math.abs(Math.sin((items[i][0] - th) / 2)) < 2e-5) return i;
      }
      return undefined;
    };
    const rot = [], mir = [];
    for (let k = 0; k < n; k++) {
      const m = items.map(([th, t], i) => {
        const j = find(th + (TAU * k) / n, t);
        return j !== undefined && (j < nd) === (i < nd) ? j : -1;
      });
      if (m.includes(-1)) return;
      rot.push(m);
    }
    if (mirror) {
      for (const [i, [th, t]] of items.entries()) {
        const j = find(-th, t);
        if (j === undefined || (j < nd) !== (i < nd)) return;
        mir[i] = j;
      }
    }
    symmetric = true;
    const sector = W / n, half = mirror ? sector / 2 : sector;
    const map = (l, m) => (l < 0 ? l : m[l]);
    for (let j = 0; j < H; j++) for (let i = 0; i < half; i++) {
      const l = lab[j * W + i];
      for (let k = 0; k < n; k++) {
        lab[j * W + ((i + k * sector) % W)] = map(l, rot[k]);
        if (mirror) lab[j * W + ((W - 1 - i + k * sector) % W)] = map(map(l, mir), rot[k]);
      }
    }
  }

  // 1. Labels ---------------------------------------------------------
  const lab = new Int32Array(N).fill(-1);
  panels.forEach((B, k) => {
    const reach = B.r * 1.4;
    const tR = reach / shape.L;
    const t0 = Math.max(0, B.t - tR), t1 = Math.min(1, B.t + tR);
    let rmin = Infinity;
    for (let s = 0; s <= 4; s++) rmin = Math.min(rmin, shape.rAt(t0 + ((t1 - t0) * s) / 4));
    rmin *= 1 - shape.profile.depth;
    const dTh = reach / Math.max(1, rmin);
    const iSpan = dTh >= Math.PI ? W : Math.ceil((dTh / TAU) * W) + 1;
    const ic = Math.floor((B.th / TAU) * W);
    const j0 = Math.max(0, Math.floor(t0 * H) - 1), j1 = Math.min(H - 1, Math.ceil(t1 * H) + 1);
    const cols = [];
    if (iSpan * 2 + 1 >= W) for (let i = 0; i < W; i++) cols.push(i);
    else for (let di = -iSpan; di <= iSpan; di++) cols.push((((ic + di) % W) + W) % W);
    for (let j = j0; j <= j1; j++) {
      for (const i of cols) {
        const c = j * W + i;
        const d = sub(cellP(c), B.c);
        if (Math.abs(dot(d, B.n)) > B.r * 0.6 || dot(cellN(c), B.n) < 0.3) continue;
        if (inPolygon(B.poly, dot(d, B.e1), dot(d, B.e2))) lab[c] = k;
      }
    }
  });

  const seedP = seeds.map((s) => shape.point(s.th, s.t));
  const seedN = seeds.map((s) => shape.frame(s.th, s.t).n);
  if (ns) {
    let tot = 0;
    for (let c = 0; c < N; c++) tot += area[c];
    const hs = Math.max(res * 2, Math.sqrt(tot / ns) * 1.2);
    const key = (p) => `${Math.floor(p[0] / hs)},${Math.floor(p[1] / hs)},${Math.floor(p[2] / hs)}`;
    const buckets = new Map();
    seedP.forEach((p, s) => { const k = key(p); if (!buckets.has(k)) buckets.set(k, []); buckets.get(k).push(s); });
    for (let c = 0; c < N; c++) {
      if (lab[c] >= 0) continue;
      const p = cellP(c), n = cellN(c);
      let best = -1, bd = Infinity;
      const bx = Math.floor(p[0] / hs), by = Math.floor(p[1] / hs), bz = Math.floor(p[2] / hs);
      for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
        const list = buckets.get(`${bx + x},${by + y},${bz + z}`);
        if (!list) continue;
        for (const s of list) {
          if (dot(seedN[s], n) < 0.2) continue;
          const d = dist(p, seedP[s]);
          if (d < bd) { bd = d; best = s; }
        }
      }
      if (best < 0 || bd > hs) {
        for (let s = 0; s < ns; s++) {
          if (dot(seedN[s], n) < 0.2) continue;
          const d = dist(p, seedP[s]);
          if (d < bd) { bd = d; best = s; }
        }
      }
      if (best >= 0) lab[c] = nd + best;
    }
  }
  symmetrize();
  let nextLabel = nd + ns;
  const isDrawn = (l) => l >= 0 && l < nd;
  const seedCell = seeds.map((s) => cellOf(s.th, s.t));
  const at = (i, j) => (j < 0 ? -2 : j >= H ? -3 : lab[j * W + (((i % W) + W) % W)]);
  const neighbours = (c) => {
    const i = c % W, j = (c - i) / W;
    const out = [j * W + ((i + 1) % W), j * W + ((i + W - 1) % W)];
    if (j > 0) out.push(c - W);
    if (j < H - 1) out.push(c + W);
    return out;
  };

  // 2. Clean-up -------------------------------------------------------
  // Diagonal-only contacts (a checkerboard 2x2) make outlines ambiguous.
  // Changes are collected first and applied together, so the result doesn't
  // depend on scan direction and mirror symmetry survives.
  function saddles() {
    let changed = false;
    for (let pass = 0; pass < 8; pass++) {
      const set = new Map(), clash = new Set();
      const want = (c, l) => { if (set.has(c) && set.get(c) !== l) clash.add(c); set.set(c, l); };
      for (let j = 0; j < H - 1; j++) {
        for (let i = 0; i < W; i++) {
          const a = j * W + i, b = j * W + ((i + 1) % W), c = a + W, d = b + W;
          if (lab[a] === lab[d] && lab[b] !== lab[a] && lab[c] !== lab[a]) {
            if (isDrawn(lab[b]) && !isDrawn(lab[c])) want(c, lab[a]); else want(b, lab[a]);
          } else if (lab[b] === lab[c] && lab[a] !== lab[b] && lab[d] !== lab[b]) {
            if (isDrawn(lab[a]) && !isDrawn(lab[d])) want(d, lab[b]); else want(a, lab[b]);
          }
        }
      }
      let any = false;
      for (const [c, l] of set) if (!clash.has(c)) { lab[c] = l; any = true; }
      if (!any) break;
      changed = true;
    }
    return changed;
  }

  function components() {
    let changed = false;
    const comp = new Int32Array(N).fill(-1);
    const comps = [];
    const stack = [];
    for (let c0 = 0; c0 < N; c0++) {
      if (comp[c0] >= 0) continue;
      const l = lab[c0], id = comps.length, cells = [c0];
      let a = 0;
      comp[c0] = id; stack.push(c0);
      while (stack.length) {
        const c = stack.pop();
        a += area[c];
        for (const m of neighbours(c)) {
          if (comp[m] < 0 && lab[m] === l) { comp[m] = id; cells.push(m); stack.push(m); }
        }
      }
      comps.push({ l, cells, area: a });
    }
    const byLabel = new Map();
    comps.forEach((o, id) => { if (!byLabel.has(o.l)) byLabel.set(o.l, []); byLabel.get(o.l).push(id); });
    const orphans = [];
    for (const [l, ids] of byLabel) {
      if (l < 0) { orphans.push(...ids); continue; }
      if (ids.length < 2) continue;
      let keep = -1;
      if (l >= nd && l < nd + ns && lab[seedCell[l - nd]] === l) keep = comp[seedCell[l - nd]];
      if (keep < 0) {
        // Two equally large parts are usually mirror images: keeping either
        // would break the symmetry, so both become panels of their own.
        const sorted = ids.map((id) => comps[id].area).sort((x, y) => y - x);
        if (sorted[0] - sorted[1] > sorted[0] * 1e-9) keep = ids.reduce((b, id) => (comps[id].area > comps[b].area ? id : b), ids[0]);
      }
      for (const id of ids) if (id !== keep) orphans.push(id);
    }
    // Orphans that touch each other mustn't swap labels, so they only look at
    // cells that stay where they are.
    const moving = new Uint8Array(N);
    for (const id of orphans) for (const c of comps[id].cells) moving[c] = 1;
    const moves = [];
    for (const id of orphans) {
      const o = comps[id];
      let to = -1;
      if (o.area < minArea) {
        const count = new Map();
        for (const c of o.cells) for (const m of neighbours(c)) {
          const l = lab[m];
          if (l !== o.l && l >= 0 && !moving[m]) count.set(l, (count.get(l) || 0) + 1);
        }
        let best = 0;
        const score = (l) => count.get(l) + (isDrawn(l) ? 0 : 1e6);
        for (const l of count.keys()) best = Math.max(best, score(l));
        const top = [...count.keys()].filter((l) => score(l) === best);
        if (top.length === 1) to = top[0];
        else if (top.length > 1) {
          // A tie is usually a piece on a mirror line: share it out between
          // the tied neighbours, cell by cell, so the result stays symmetric.
          const own = new Map(), inO = new Set(o.cells);
          let front = [];
          for (const c of o.cells) {
            for (const m of neighbours(c)) if (!moving[m] && top.includes(lab[m])) { own.set(c, lab[m]); front.push(c); break; }
          }
          while (front.length) {
            const next = [];
            for (const c of front) for (const m of neighbours(c)) {
              if (inO.has(m) && !own.has(m)) { own.set(m, own.get(c)); next.push(m); }
            }
            front = next;
          }
          moves.push([{ cells: o.cells.filter((c) => own.has(c)) }, own]);
          continue;
        }
      }
      moves.push([o, to]);
    }
    for (const [o, to0] of moves) {
      if (to0 instanceof Map) { for (const c of o.cells) lab[c] = to0.get(c); changed = true; continue; }
      const to = to0 < 0 ? nextLabel++ : to0;
      for (const c of o.cells) lab[c] = to;
      changed = true;
    }
    return changed;
  }

  // Corner (vi, vj) of the grid, vj in 0..H. Key: vj * W + vi.
  const cornerPos = new Map();
  const cpos = (k) => {
    let p = cornerPos.get(k);
    if (!p) { const vi = k % W, vj = (k - vi) / W; p = shape.point((vi * TAU) / W, vj / H); cornerPos.set(k, p); }
    return p;
  };
  let pinned = new Map(); // corner key -> [[panel, corner index], ...]
  const isVertex = (k) => {
    if (pinned.has(k)) return true;
    const vi = k % W, vj = (k - vi) / W;
    const s = new Set([at(vi - 1, vj - 1), at(vi, vj - 1), at(vi - 1, vj), at(vi, vj)]);
    return s.size >= 3;
  };

  function trace() {
    const edges = new Map(); // label -> Map(from -> [to, other])
    const put = (l, a, b, o) => {
      if (!edges.has(l)) edges.set(l, new Map());
      edges.get(l).set(a, [b, o]);
    };
    const K = (i, j) => j * W + (((i % W) + W) % W);
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const l = lab[j * W + i];
      let o;
      if ((o = at(i, j - 1)) !== l) put(l, K(i, j), K(i + 1, j), o);
      if ((o = at(i + 1, j)) !== l) put(l, K(i + 1, j), K(i + 1, j + 1), o);
      if ((o = at(i, j + 1)) !== l) put(l, K(i + 1, j + 1), K(i, j + 1), o);
      if ((o = at(i - 1, j)) !== l) put(l, K(i, j + 1), K(i, j), o);
    }
    const loops = new Map();
    for (const [l, m] of edges) {
      const seen = new Set(), list = [];
      for (const start of m.keys()) {
        if (seen.has(start)) continue;
        const corners = [], others = [];
        let k = start, guard = 0;
        while (!seen.has(k) && guard++ < 1e6) {
          seen.add(k);
          const e = m.get(k);
          if (!e) break;
          corners.push(k); others.push(e[1]);
          k = e[0];
        }
        list.push({ corners, others });
      }
      loops.set(l, list);
    }
    return loops;
  }

  function pins(loops) {
    pinned = new Map();
    panels.forEach((B, k) => {
      const loop = loops.get(k)?.[0];
      if (!loop) return;
      B.corners.forEach((q, m) => {
        let best = -1, bd = Infinity;
        for (const c of loop.corners) { const d = dist(cpos(c), q); if (d < bd) { bd = d; best = c; } }
        if (best >= 0 && bd < res * 2.5) {
          if (!pinned.has(best)) pinned.set(best, []);
          pinned.get(best).push([k, m]);
        }
      });
    });
  }

  function mergeInto(l, others, skip) {
    const count = new Map();
    for (const o of others) if (o >= 0 && o !== l && !skip?.has(o)) count.set(o, (count.get(o) || 0) + 1 + (isDrawn(o) ? 0 : 1e6));
    let to = -1, best = 0;
    for (const [o, n] of count) if (n > best) { best = n; to = o; }
    if (to < 0) return false;
    for (let c = 0; c < N; c++) if (lab[c] === l) lab[c] = to;
    return true;
  }

  function split(l) {
    let sx = 0, sy = 0;
    const cells = [];
    for (let c = 0; c < N; c++) if (lab[c] === l) {
      const th = (((c % W) + 0.5) * TAU) / W;
      sx += Math.cos(th); sy += Math.sin(th); cells.push(c);
    }
    const m = Math.atan2(sy, sx), nl = nextLabel++;
    for (const c of cells) if (Math.sin((((c % W) + 0.5) * TAU) / W - m) > 0) lab[c] = nl;
  }

  // A flat panel can contain at most one fixed edge: two stamped edges are in
  // general not in one plane (and two edges of the same stamped panel would
  // force it into that panel's plane). Any other panel touching more than one
  // stamped edge is split between the two touches farthest apart. Touches of
  // a grid cell or two are artefacts and don't count.
  function contacts(loops) {
    let changed = false;
    for (const [l, list] of loops) {
      if (isDrawn(l) || l < 0) continue;
      const { corners: cs, others } = list[0];
      const n = cs.length;
      let start = others.findIndex((o, i) => o !== others[(i + n - 1) % n]);
      if (start < 0) continue;
      const runs = [];
      for (let k = 0; k < n; k++) {
        const i = (start + k) % n, o = others[i];
        if (!runs.length || runs[runs.length - 1].o !== o) runs.push({ o, pts: [] });
        runs[runs.length - 1].pts.push(cpos(cs[i]), cpos(cs[(i + 1) % n]));
      }
      const touches = [];
      for (const r of runs) {
        if (!isDrawn(r.o)) continue;
        const B = panels[r.o];
        // Split the run by which polygon edge each point is nearest to.
        const byEdge = new Map();
        for (const p of r.pts) {
          const d = sub(p, B.c), x = dot(d, B.e1), y = dot(d, B.e2);
          let best = 0, bd = Infinity;
          B.poly.forEach(([ax, ay], e) => {
            const [bx, by] = B.poly[(e + 1) % B.poly.length], dx = bx - ax, dy = by - ay;
            const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
            const dd = Math.hypot(ax + dx * u - x, ay + dy * u - y);
            if (dd < bd) { bd = dd; best = e; }
          });
          if (!byEdge.has(best)) byEdge.set(best, []);
          byEdge.get(best).push(p);
        }
        for (const pts of byEdge.values()) {
          if (pts.length < 6) continue;
          touches.push(pts.reduce((a, p) => add(a, mul(p, 1 / pts.length)), [0, 0, 0]));
        }
      }
      if (touches.length < 2) continue;
      let A = null, Bm = null, far = -1;
      for (let i = 0; i < touches.length; i++) for (let j = i + 1; j < touches.length; j++) {
        const dd = dist(touches[i], touches[j]);
        if (dd > far) { far = dd; A = touches[i]; Bm = touches[j]; }
      }
      const side = [];
      let aIn = 0, aOut = 0;
      for (let c = 0; c < N; c++) if (lab[c] === l) {
        const out = dist(cellP(c), Bm) < dist(cellP(c), A);
        side.push([c, out]);
        if (out) aOut += area[c]; else aIn += area[c];
      }
      // Splitting off a sliver would be worse than a panel that's a little out of flat.
      if (Math.min(aIn, aOut) < minArea * 0.4) continue;
      const nl = nextLabel++;
      for (const [c, out] of side) if (out) lab[c] = nl;
      changed = true;
    }
    return changed;
  }

  // Regions that join neighbours in the same pass don't join each other, so
  // the outcome doesn't depend on the order they're visited in.
  function mergeAll(list) {
    const skip = new Set(list.map(([l]) => l));
    let changed = false;
    for (const [l, others] of list) if (mergeInto(l, others, skip)) changed = true;
    return changed;
  }

  let loops;
  let rounds = 0, settled = false;
  const clean = () => {
    saddles();
    for (let k = 0; k < 4 && components(); k++) saddles();
    loops = trace();
    pins(loops);
  };
  for (; rounds < 40 && !settled; rounds++) {
    clean();
    // Tiny regions first: they join a neighbour.
    const areas = new Map();
    for (let c = 0; c < N; c++) areas.set(lab[c], (areas.get(lab[c]) || 0) + area[c]);
    let changed = false;
    const tiny = [];
    for (const [l, list] of loops) if (!isDrawn(l) && areas.get(l) < minArea * 0.3) tiny.push([l, list.flatMap((q) => q.others)]);
    changed = mergeAll(tiny);
    // A strip hugging a stamped panel, a cell or two wide, is raster noise
    // around the panel's outline: it joins a neighbour.
    if (!changed) {
      const strips = [], stripOf = new Map();
      for (const [l, list] of loops) {
        if (isDrawn(l) || l < 0 || areas.get(l) >= minArea) continue;
        const ds = [...new Set(list.flatMap((q) => q.others))].filter(isDrawn);
        if (ds.length !== 1) continue;
        let ok = true;
        for (let c = 0; c < N && ok; c++) {
          if (lab[c] !== l) continue;
          const p = cellP(c);
          ok = ds.some((k) => {
            const B = panels[k], d = sub(p, B.c);
            return polyEdgeDistance(B.poly, dot(d, B.e1), dot(d, B.e2)) < res * 2;
          });
        }
        if (ok) { strips.push(l); stripOf.set(l, ds[0]); }
      }
      // They join the panel they hug: its outline is fixed by its corners anyway.
      for (const l of strips) mergeInto(l, [stripOf.get(l)]);
      changed = strips.length > 0;
    }
    if (!changed) changed = contacts(loops);
    if (!changed) {
      // A ring around a stamp: small ones join a neighbour, large ones are cut in two.
      const rings = [];
      for (const [l, list] of loops) {
        if (list.length < 2) continue;
        if (!isDrawn(l) && areas.get(l) < minArea) rings.push([l, list.flatMap((q) => q.others)]);
        else { split(l); changed = true; }
      }
      if (mergeAll(rings)) changed = true;
    }
    if (!changed) {
      // Fewer than three corners can't make a panel.
      const few = [];
      for (const [l, list] of loops) if (list[0].corners.filter(isVertex).length < 3) few.push([l, list[0].others]);
      changed = mergeAll(few);
    }
    settled = !changed;
  }
  if (!settled) clean();

  // 3. Faces ----------------------------------------------------------
  const vid = new Map();
  const vpos = [], vpin = [], vrim = [];
  const faces = [];
  const repCell = new Map();
  for (let c = 0; c < N; c++) if (!repCell.has(lab[c])) repCell.set(lab[c], c);
  // A boundary that bends away from the straight line between its two ends
  // gets corners where it bends most (Douglas-Peucker), or straightening it
  // could fold the panel over its neighbour.
  const bend = new Set();
  const corner = (k) => isVertex(k) || bend.has(k);
  const simplify = (run) => {
    if (run.length < 3) return;
    const a = cpos(run[0]), b = cpos(run[run.length - 1]), ab = sub(b, a), l2 = dot(ab, ab) || 1;
    let far = -1, fd = 0;
    for (let i = 1; i < run.length - 1; i++) {
      const p = sub(cpos(run[i]), a), u = Math.max(0, Math.min(1, dot(p, ab) / l2));
      const d = dist(cpos(run[i]), add(a, mul(ab, u)));
      if (d > fd) { fd = d; far = i; }
    }
    if (far < 0 || fd < Math.max(res * 2, Math.sqrt(l2) * 0.15)) return;
    bend.add(run[far]);
    simplify(run.slice(0, far + 1));
    simplify(run.slice(far));
  };
  for (const [, list] of loops) {
    const cs = list[0].corners, n = cs.length, at0 = cs.findIndex(isVertex);
    if (at0 < 0) continue;
    let run = [cs[at0]];
    for (let s = 1; s <= n; s++) {
      const k = cs[(at0 + s) % n];
      run.push(k);
      if (isVertex(k)) { simplify(run); run = [k]; }
    }
  }
  for (const [l, list] of loops) {
    const ids = [];
    for (const k of list[0].corners) {
      if (!corner(k)) continue;
      if (!vid.has(k)) {
        vid.set(k, vpos.length);
        const pin = pinned.get(k);
        vpin.push(pin || null);
        vrim.push(k < W || k >= W * H);
        vpos.push(pin ? mul(pin.reduce((a, [b, m]) => add(a, panels[b].corners[m]), [0, 0, 0]), 1 / pin.length) : cpos(k));
      }
      ids.push(vid.get(k));
    }
    faces.push({ l, v: ids, kind: isDrawn(l) ? l : -1, seed: l >= nd && l < nd + ns ? l - nd : -1 });
  }

  // Merge vertices that ended up closer than a grid cell or so.
  const parent = vpos.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const eps = res * 1.5;
  // Shortest edges first, judged on the original positions, so the result
  // doesn't depend on the order of the faces (and symmetric twins merge alike).
  const short = [];
  for (const f of faces) {
    for (let i = 0; i < f.v.length; i++) {
      const a = f.v[i], b = f.v[(i + 1) % f.v.length];
      const d = dist(vpos[a], vpos[b]);
      if (a !== b && d < eps) short.push([d, Math.min(a, b), Math.max(a, b)]);
    }
  }
  short.sort((x, y) => x[0] - y[0]);
  for (const [, a0, b0] of short) {
    const a = find(a0), b = find(b0);
    if (a === b) continue;
    // Two corners of the same stamped panel never merge; corners of different ones may.
    if (vpin[a] && vpin[b] && vpin[a].some((p) => vpin[b].some((q) => q[0] === p[0] && q[1] !== p[1]))) continue;
    const keep = vpin[b] && !vpin[a] ? b : a, drop = keep === a ? b : a;
    if (vpin[drop]) vpin[keep] = [...(vpin[keep] || []), ...vpin[drop]];
    vrim[keep] = vrim[keep] || vrim[drop];
    parent[drop] = keep;
  }
  // Each merged vertex sits at the middle of its group, or on its stamped corner.
  const orig = vpos.map((p) => [...p]);
  const centre = () => {
    const sum = new Map();
    orig.forEach((p, i) => {
      const r = find(i);
      if (vpin[r] && !vpin[i]) return;
      const s = sum.get(r) || [0, 0, 0, 0];
      s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3]++;
      sum.set(r, s);
    });
    for (const [r, s] of sum) vpos[r] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]];
  };
  centre();
  // Where two stamped panels nearly meet at a corner, the gap between them
  // narrows below a grid cell before it closes: its last junction belongs on
  // that shared corner.
  const stampsAt = new Map();
  for (const f of faces) if (f.kind >= 0) for (const v of f.v) {
    const r = find(v);
    if (!stampsAt.has(r)) stampsAt.set(r, new Set());
    stampsAt.get(r).add(f.kind);
  }
  const reach = [];
  for (const f of faces) {
    for (let i = 0; i < f.v.length; i++) {
      const a = find(f.v[i]), b = find(f.v[(i + 1) % f.v.length]);
      for (const [u, w] of [[a, b], [b, a]]) {
        if (u === w || vpin[u] || !vpin[w]) continue;
        const S = stampsAt.get(u);
        if (!S || S.size < 2) continue;
        const shared = new Set(vpin[w].map((p) => p[0]).filter((k) => S.has(k)));
        const d = dist(vpos[u], vpos[w]);
        if (shared.size >= 2 && d < eps * 3) reach.push([d, u, w]);
      }
    }
  }
  // A junction on a stamped edge just short of that panel's corner would
  // leave a stub of edge, and the neighbour wrapping round the corner can't
  // be flat: the junction moves onto the corner.
  for (const f of faces) {
    if (f.kind < 0) continue;
    for (let i = 0; i < f.v.length; i++) {
      const u = find(f.v[i]);
      if (vpin[u]) continue;
      for (const w of [find(f.v[(i + 1) % f.v.length]), find(f.v[(i + f.v.length - 1) % f.v.length])]) {
        if (!vpin[w] || !vpin[w].some((p) => p[0] === f.kind)) continue;
        const d = dist(vpos[u], vpos[w]);
        if (d < eps * 2) reach.push([d, u, w]);
      }
    }
  }
  reach.sort((x, y) => x[0] - y[0]);
  // A junction exactly halfway between two corners (on a mirror line) stays put.
  const firstFor = new Map();
  for (const r of reach) if (!firstFor.has(r[1])) firstFor.set(r[1], r);
  for (const r of reach) {
    const f0 = firstFor.get(r[1]);
    if (r !== f0 && find(r[2]) !== find(f0[2]) && r[0] - f0[0] < 0.01) f0.tie = true;
  }
  for (const [, u, w] of reach) {
    if (firstFor.get(u).tie || find(u) !== u || vpin[u]) continue;
    vrim[w] = vrim[w] || vrim[u];
    parent[u] = find(w);
  }
  centre();
  const remap = new Map(), V = [], PIN = [], RIM = [];
  const outFaces = [];
  for (const f of faces) {
    let ids = f.v.map(find).filter((v, i, a) => v !== a[(i + a.length - 1) % a.length]);
    for (let guard = 0; guard < 8; guard++) {
      const seen = new Map();
      let cut = null;
      ids.forEach((v, i) => { if (seen.has(v) && !cut) cut = [seen.get(v), i]; seen.set(v, i); });
      if (!cut) break;
      const a = ids.slice(cut[0], cut[1]), b = [...ids.slice(cut[1]), ...ids.slice(0, cut[0])];
      ids = a.length >= b.length ? a : b;
    }
    if (ids.length < 3) continue;
    const mapped = ids.map((v) => {
      if (!remap.has(v)) { remap.set(v, V.length / 3); V.push(...vpos[v]); PIN.push(vpin[v]); RIM.push(vrim[v]); }
      return remap.get(v);
    });
    outFaces.push({ v: mapped, kind: f.kind, seed: f.seed, cell: repCell.get(f.l) });
  }
  const X = new Float64Array(V);
  const nv = X.length / 3;

  // Faces face outwards.
  for (const f of outFaces) {
    const { n } = newell(X, f.v);
    if (dot(n, cellN(f.cell)) < 0) f.v.reverse();
  }

  // 4. Flatten --------------------------------------------------------
  // Alternate: fit a plane to every panel, then put every vertex where its
  // panels' planes meet (least squares). A spring along the surface normal
  // keeps vertices near the shape; it fades out, so in the end a vertex where
  // three panels meet lies exactly on all three planes.
  // With symmetry, match every vertex with its symmetric images once; the
  // solver then keeps them exactly symmetric (small differences would
  // otherwise grow while flattening).
  const vx = (i) => [X[i * 3], X[i * 3 + 1], X[i * 3 + 2]];
  let orbit = null;
  if (symmetric) {
    const n = Math.max(1, opts.sym | 0), G = [];
    for (let k = 0; k < n; k++) for (const m of opts.mirror ? [false, true] : [false]) {
      const c = Math.cos((TAU * k) / n), s = Math.sin((TAU * k) / n);
      G.push({
        fwd: ([x, y, z]) => { const zz = m ? -z : z; return [x * c - zz * s, y, x * s + zz * c]; },
        inv: ([x, y, z]) => { const xr = x * c + z * s, zr = -x * s + z * c; return [xr, y, m ? -zr : zr]; },
      });
    }
    const cell = res, key = (p) => `${Math.round(p[0] / cell)},${Math.round(p[1] / cell)},${Math.round(p[2] / cell)}`;
    const hash = new Map();
    for (let i = 0; i < nv; i++) { const k = key(vx(i)); if (!hash.has(k)) hash.set(k, []); hash.get(k).push(i); }
    const findNear = (p) => {
      const [a, b, c] = key(p).split(',').map(Number);
      let best = -1, bd = res * 0.3;
      for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
        for (const i of hash.get(`${a + x},${b + y},${c + z}`) || []) { const d = dist(vx(i), p); if (d < bd) { bd = d; best = i; } }
      }
      return best;
    };
    const maps = G.map((g) => { const m = new Int32Array(nv); for (let i = 0; i < nv; i++) m[i] = findNear(g.fwd(vx(i))); return m; });
    if (maps.every((m) => m.every((i) => i >= 0))) orbit = { G, maps };
  }
  const symmetrizeX = () => {
    if (!orbit) return;
    const Y = new Float64Array(X.length), k = orbit.G.length;
    orbit.G.forEach((g, gi) => {
      const m = orbit.maps[gi];
      for (let i = 0; i < nv; i++) {
        const p = g.inv([X[m[i] * 3], X[m[i] * 3 + 1], X[m[i] * 3 + 2]]);
        Y[i * 3] += p[0] / k; Y[i * 3 + 1] += p[1] / k; Y[i * 3 + 2] += p[2] / k;
      }
    });
    X.set(Y);
  };
  symmetrizeX();
  const anchor = X.slice();
  const vfaces = Array.from({ length: nv }, () => []);
  outFaces.forEach((f, fi) => f.v.forEach((i) => vfaces[i].push(fi)));
  const vnorm = vfaces.map((list) => {
    const s = list.reduce((a, fi) => add(a, cellN(outFaces[fi].cell)), [0, 0, 0]);
    const l = Math.hypot(...s) || 1;
    return [s[0] / l, s[1] / l, s[2] / l];
  });
  // Each round every panel pulls its vertices onto its best-fit plane,
  // stamped panels pull theirs onto the stamped outline, and springs pull
  // vertices back to the surface along its normal (strong) and towards where
  // they started (weak); every vertex moves to the weighted average. The
  // springs weaken over the first rounds, then let go almost completely so the
  // panels can become flat. Over-relaxation speeds this up; if a step makes
  // things worse it's undone and calmed down.
  const iters = opts.iters ?? 1500, phase = opts.phase ?? 400, tol = opts.tol ?? 0.005;
  const muEnd = opts.muEnd ?? 0.01, hold = opts.hold ?? 0.0005, freeMu = opts.freeMu ?? 0.0005;
  let flatFaces = outFaces.filter((f) => f.kind < 0 && f.v.length > 3);
  const acc = new Float64Array(nv * 3), wsum = new Float64Array(nv);
  const pull = (i, p, w) => { acc[i * 3] += p[0] * w; acc[i * 3 + 1] += p[1] * w; acc[i * 3 + 2] += p[2] * w; wsum[i] += w; };
  const flatness = () => {
    let m = 0;
    for (const f of flatFaces) {
      const { n, c } = newell(X, f.v);
      for (const i of f.v) m = Math.max(m, Math.abs(dot(sub(vx(i), c), n)));
    }
    return m;
  };
  // Stamped panels are flat by definition: every vertex of one lies in its
  // plane, and a vertex shared by several lies where their planes meet
  // (alternating projections converge to that line or point).
  const stampPlanes = () => {
    const at = Array.from({ length: nv }, () => []);
    for (const f of outFaces) if (f.kind >= 0) for (const i of f.v) if (!at[i].includes(f.kind)) at[i].push(f.kind);
    return at;
  };
  let onStamps = stampPlanes();
  const projectStamps = () => {
    for (let i = 0; i < nv; i++) {
      const ks = onStamps[i];
      if (!ks.length) continue;
      let p = vx(i);
      for (let r = 0; r < (ks.length > 1 ? 12 : 1); r++) {
        for (const k of ks) { const B = panels[k]; p = sub(p, mul(B.n, dot(sub(p, B.c), B.n))); }
      }
      X[i * 3] = p[0]; X[i * 3 + 1] = p[1]; X[i * 3 + 2] = p[2];
    }
  };
  const backup = X.slice();
  const solve = () => {
    let omega = opts.omega ?? 1.7, last = Infinity, bestFl = Infinity;
    const best = X.slice();
    for (let it = 0; it < iters; it++) {
      acc.fill(0); wsum.fill(0);
      const free = it >= phase;
      const mu = free ? freeMu : Math.max(muEnd, 0.3 * (1 - it / 150)), hd = free ? freeMu * 0.1 : hold;
      for (let i = 0; i < nv; i++) {
        const x = vx(i), an = [anchor[i * 3], anchor[i * 3 + 1], anchor[i * 3 + 2]], m = vnorm[i];
        pull(i, sub(x, mul(m, dot(m, sub(x, an)))), mu);
        pull(i, an, RIM[i] ? Math.max(mu, 0.02) : hd);
      }
      for (const f of outFaces) {
        if (f.kind >= 0) {
          const B = panels[f.kind];
          for (const i of f.v) {
            const pin = PIN[i]?.find((p) => p[0] === f.kind);
            pull(i, pin ? B.corners[pin[1]] : onOutline(B, vx(i)), 4);
          }
        }
      }
      for (const f of flatFaces) {
        const { n, c } = newell(X, f.v);
        for (const i of f.v) { const p = vx(i); pull(i, sub(p, mul(n, dot(sub(p, c), n))), 1); }
      }
      const om = it < 150 || (it >= phase && it < phase + 25) ? 1 : omega;
      for (let i = 0; i < nv * 3; i++) X[i] += om * (acc[i] / wsum[(i / 3) | 0] - X[i]);
      projectStamps();
      symmetrizeX();
      if (it % 25 === 24) {
        const fl = flatness();
        if (!(fl <= last * 1.5 + 0.01)) { X.set(backup); omega = 1 + (omega - 1) / 2; continue; }
        backup.set(X); last = fl;
        if (fl < bestFl) { bestFl = fl; best.set(X); }
        if (it > phase && fl < tol) break;
      }
    }
    // Sliding along without getting flatter only drifts off the shape: keep the flattest state.
    if (bestFl < Infinity) X.set(best);
    projectStamps();
  };

  solve();
  // Panels that can't be flat where they are (typical on saddle-shaped areas)
  // are split in two along the diagonal that leaves both halves flattest.
  const planeDev = (ids) => {
    if (ids.length < 4) return 0;
    const { n, c } = newell(X, ids);
    return Math.max(...ids.map((i) => Math.abs(dot(sub(vx(i), c), n))));
  };
  const splitTol = opts.splitTol ?? 0.5;
  // How many separate stamped edges a chain of vertices runs along: a panel
  // along two of them can't be flat unless it lies in the stamp's plane.
  const stampEdge = new Set();
  const ekey = (a, b) => (a < b ? `${a},${b}` : `${b},${a}`);
  const contactsOf = (ids, closed) => {
    let n = 0, prev = null;
    const m = closed ? ids.length : ids.length - 1;
    for (let i = 0; i < m; i++) {
      const a = ids[i], b = ids[(i + 1) % ids.length];
      if (!stampEdge.has(ekey(a, b))) { prev = null; continue; }
      const d = norm(sub(vx(b), vx(a)));
      if (!prev || dot(prev, d) < 0.996) n++;
      prev = d;
    }
    return n;
  };
  for (let round = 0; round < (opts.splits ?? 2); round++) {
    stampEdge.clear();
    for (const f of outFaces) if (f.kind >= 0) f.v.forEach((a, i) => stampEdge.add(ekey(a, f.v[(i + 1) % f.v.length])));
    let any = false;
    for (const f of [...outFaces]) {
      if (f.kind >= 0 || f.v.length < 4 || planeDev(f.v) < splitTol) continue;
      const k = f.v.length, whole = newell(X, f.v), wraps = contactsOf(f.v, true) > 1;
      // A panel that is its own mirror image may only be cut along a line that is too.
      const own = new Set(f.v);
      const stab = orbit ? orbit.maps.filter((m) => f.v.every((v) => own.has(m[v]))) : [];
      let best = null;
      for (let i = 0; i < k; i++) for (let j = i + 2; j < k; j++) {
        if (i === 0 && j === k - 1) continue;
        const a = f.v[i], b = f.v[j];
        if (stab.some((m) => !((m[a] === a && m[b] === b) || (m[a] === b && m[b] === a)))) continue;
        const A = f.v.slice(i, j + 1), Bv = [...f.v.slice(j), ...f.v.slice(0, i + 1)];
        // Both halves must stay real panels facing the same way.
        // and stay cuttable: no slivers, no needle points.
        // A cut that frees a panel from a second stamped edge may leave a
        // smaller piece than other cuts are allowed to.
        const sepCut = wraps && contactsOf(A, true) <= 1 && contactsOf(Bv, true) <= 1;
        const minA = minArea * (sepCut ? 0.15 : 0.5), minAng = sepCut ? 12 : 20;
        const ok = [A, Bv].every((h) => {
          const q = newell(X, h);
          if (q.area < minA || dot(q.n, whole.n) < 0.7) return false;
          return h.every((v, i) => {
            const p = vx(v), a = norm(sub(vx(h[(i + h.length - 1) % h.length]), p)), b = norm(sub(vx(h[(i + 1) % h.length]), p));
            return dot(a, b) < Math.cos((minAng * Math.PI) / 180);
          });
        });
        if (!ok) continue;
        // Cuts that leave each half along at most one stamped edge come first:
        // those halves can always be made flat.
        const sep = sepCut;
        const score = Math.max(planeDev(A), planeDev(Bv)) + 0.02 * Math.abs(A.length - Bv.length) - (sep ? 1e3 : 0);
        if (!best || score < best.score) best = { score, A, Bv, sep };
      }
      if (!best || (!best.sep && best.score > planeDev(f.v) * 0.5)) continue;
      f.v = best.A;
      outFaces.push({ ...f, v: best.Bv, split: true });
      f.split = true;
      any = true;
    }
    if (!any) break;
    onStamps = stampPlanes();
    flatFaces = outFaces.filter((f) => f.kind < 0 && f.v.length > 3);
    vfaces.forEach((l) => (l.length = 0));
    outFaces.forEach((f, fi) => f.v.forEach((i) => vfaces[i].push(fi)));
    solve();
  }

  let maxDev = 0;
  for (const f of outFaces) {
    let n, c;
    if (f.kind >= 0) { n = panels[f.kind].n; c = panels[f.kind].c; } else ({ n, c } = newell(X, f.v));
    if (f.kind >= 0) {
      const ctr = newell(X, f.v).c;
      c = sub(ctr, mul(n, dot(sub(ctr, c), n)));
    }
    let dev = 0;
    for (const i of f.v) dev = Math.max(dev, Math.abs(dot(sub(vx(i), c), n)));
    f.n = n; f.c = c; f.dev = dev;
    maxDev = Math.max(maxDev, dev);
  }

  // Edges: interior ones are shared by exactly two faces.
  const edgeFaces = new Map();
  outFaces.forEach((f, fi) => f.v.forEach((a, i) => {
    const b = f.v[(i + 1) % f.v.length], k = a < b ? a * nv + b : b * nv + a;
    if (!edgeFaces.has(k)) edgeFaces.set(k, []);
    edgeFaces.get(k).push(fi);
  }));
  let badEdges = 0;
  for (const list of edgeFaces.values()) if (list.length > 2) badEdges++;

  return { verts: X, faces: outFaces, maxDev, badEdges, W, H, res, rounds, settled, symmetric: !!orbit };
}

// Which face each edge borders: returns, per face, the neighbouring face index
// across each edge (edge i runs from vertex i to i + 1), or -1 at the rim.
export function faceNeighbours(mesh) {
  const nv = mesh.verts.length / 3;
  const map = new Map();
  mesh.faces.forEach((f, fi) => f.v.forEach((a, i) => {
    const b = f.v[(i + 1) % f.v.length], k = a < b ? a * nv + b : b * nv + a;
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(fi);
  }));
  return mesh.faces.map((f, fi) => f.v.map((a, i) => {
    const b = f.v[(i + 1) % f.v.length], k = a < b ? a * nv + b : b * nv + a;
    const list = map.get(k);
    return list.find((x) => x !== fi) ?? -1;
  }));
}
