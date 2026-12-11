// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

import { initPage, guardStore } from '../../shared/page.js';
import { extendStrings, t } from '../../shared/i18n.js';
import { h } from '../../shared/dom.js';
import { openStore } from '../../shared/storage.js';
import { confirmDialog } from '../../shared/dialog.js';
import { strings } from './strings.js';
import { PRESETS, buildShape, cleanProfile, regularPolygon, buildPanel, TAU, dot, sub, add, mul, dist } from './shape.js';
import * as E from './edit.js';
import { createView } from './view.js';
import { createProfileEditor } from './profile.js';
import { sheetSVG } from './pattern.js';

extendStrings(strings);

const TOOL_ID = 'lamp-panels';
const name = t(`${TOOL_ID}.name`);
const T = (k, v) => t(`${TOOL_ID}.${k}`, v);
const { main } = initPage({ toolId: TOOL_ID, toolName: name, license: 'MIT', sourcePath: 'tools/lamp-panels/' });

// Saved: the design (shape, stamped panels, seed points) and the settings.
const store = openStore(TOOL_ID, { version: 1 });
const saving = await guardStore(store, name);

// Settings ------------------------------------------------------------

const DEFAULTS = {
  tool: 'stamp', size: 45, autoFill: true, labels: false, solid: true,
  sym: { n: 6, mirror: true },
  stamp: { sides: 6, width: 60, turn: 0, follow: true, ring: true },
  glass: { thickness: 3, gap: 1, ref: 'inner' },
};
const num = (v, lo, hi, d) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
function cleanSettings(s) {
  const o = s && typeof s === 'object' ? s : {};
  const st = o.stamp || {}, g = o.glass || {}, sy = o.sym || {};
  return {
    tool: ['stamp', 'seed', 'erase', 'turn'].includes(o.tool) ? o.tool : DEFAULTS.tool,
    size: num(o.size, 10, 300, DEFAULTS.size),
    autoFill: typeof o.autoFill === 'boolean' ? o.autoFill : DEFAULTS.autoFill,
    labels: o.labels === true,
    solid: typeof o.solid === 'boolean' ? o.solid : DEFAULTS.solid,
    sym: { n: Math.round(num(sy.n, 1, 24, DEFAULTS.sym.n)), mirror: typeof sy.mirror === 'boolean' ? sy.mirror : DEFAULTS.sym.mirror },
    stamp: {
      sides: Math.round(num(st.sides, 3, 12, DEFAULTS.stamp.sides)),
      width: num(st.width, 8, 400, DEFAULTS.stamp.width),
      turn: num(st.turn, -360, 360, DEFAULTS.stamp.turn),
      follow: typeof st.follow === 'boolean' ? st.follow : DEFAULTS.stamp.follow,
      ring: typeof st.ring === 'boolean' ? st.ring : DEFAULTS.stamp.ring,
    },
    glass: {
      thickness: num(g.thickness, 0, 20, DEFAULTS.glass.thickness),
      gap: num(g.gap, 0, 10, DEFAULTS.glass.gap),
      ref: ['inner', 'middle', 'outer'].includes(g.ref) ? g.ref : DEFAULTS.glass.ref,
    },
  };
}
let settings = cleanSettings(saving ? store.get('settings') : null);
const editOpts = () => ({ sym: settings.sym, size: settings.size, ring: settings.stamp.ring });
let seedCounter = Math.floor(Math.random() * 1e6);
const random = () => E.rng(++seedCounter);

function freshDesign(profile = PRESETS.dome) {
  const shapeDef = cleanProfile(profile);
  const s = buildShape(shapeDef);
  return E.layout({ shape: shapeDef, panels: [], seeds: [] }, s, 'rows', editOpts(), random());
}

let design = saving ? E.cleanDesign(store.get('design'), null) : null;
if (!design || !design.shape) design = freshDesign();
design.shape = cleanProfile(design.shape);
let shape = buildShape(design.shape);
const past = [], future = [];
let result = null, selected = -1;

let saveTimer = 0;
function writeNow() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (!saving) return;
  store.set('design', E.compact(design));
  store.set('settings', settings);
}
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeNow, 300);
}
// Leaving the page (or reloading) right after a change still keeps it.
addEventListener('pagehide', () => { if (saveTimer) writeNow(); });

// Elements ------------------------------------------------------------

const uid = (() => { let n = 0; return (p) => `lp-${p}-${++n}`; })();

function field(label, input, help) {
  const id = uid('f');
  input.id = id;
  const helpEl = help ? h('p', { class: 'lp-help', id: `${id}-help` }, help) : null;
  if (helpEl) input.setAttribute('aria-describedby', helpEl.id);
  return h('div', { class: 'lp-field' }, h('label', { for: id }, label), input, helpEl);
}
function numberField(label, get, set, { min, max, step = 1 }, help) {
  const input = h('input', { type: 'number', min, max, step, inputmode: 'decimal', value: get() });
  input.addEventListener('change', () => {
    const v = parseFloat(input.value);
    if (!Number.isFinite(v)) { input.value = get(); return; }
    const c = Math.min(max, Math.max(min, v));
    input.value = c;
    set(c);
  });
  const el = field(label, input, help);
  el.refresh = () => { input.value = get(); };
  return el;
}
function checkField(label, get, set) {
  const id = uid('c');
  const input = h('input', { type: 'checkbox', id });
  input.checked = get();
  input.addEventListener('change', () => set(input.checked));
  const el = h('div', { class: 'lp-check' }, input, h('label', { for: id }, label));
  el.refresh = () => { input.checked = get(); };
  return el;
}
const btn = (label, onclick, cls = 'btn') => h('button', { type: 'button', class: cls, onclick }, label);
const fieldset = (legend, ...kids) => h('fieldset', { class: 'lp-group' }, h('legend', {}, legend), ...kids);

// View and tools
const canvas = h('canvas', {
  class: 'lp-canvas', tabindex: '0', role: 'application',
  'aria-label': T('view'), 'aria-describedby': 'lp-view-help',
});
const view = createView(canvas);
const viewHelp = h('p', { class: 'lp-help', id: 'lp-view-help' }, T('viewHelp'));
const status = h('p', { class: 'lp-status', role: 'status' });
const working = h('span', { class: 'lp-working', 'aria-hidden': 'true', hidden: true }, T('working'));
const toolBtns = ['stamp', 'seed', 'erase', 'turn'].map((k) => h('button', {
  type: 'button', class: 'seg-btn', 'data-tool': k, 'aria-pressed': String(settings.tool === k),
  onclick: () => setTool(k),
}, T(`tool.${k}`)));
const undoBtn = btn(T('undo'), () => undo());
const redoBtn = btn(T('redo'), () => redo());
const toolbar = h('div', { class: 'lp-toolbar' },
  h('div', { class: 'seg lp-tools', role: 'group', 'aria-label': T('tools') }, toolBtns),
  h('div', { class: 'lp-history' }, undoBtn, redoBtn));

function setTool(k) {
  settings.tool = k;
  toolBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === k)));
  canvas.dataset.tool = k;
  view.setOverlays([]);
  save();
}
canvas.dataset.tool = settings.tool;

// Panels tab
const sidesSel = h('select', {}, Array.from({ length: 10 }, (_, i) => h('option', { value: i + 3 }, String(i + 3))));
sidesSel.value = String(settings.stamp.sides);
sidesSel.addEventListener('change', () => { settings.stamp.sides = +sidesSel.value; save(); });
const fields = [];
const keep = (el) => { fields.push(el); return el; };
const recomputeSetting = () => { save(); requestCompute(); };

const panelsTab = h('div', {},
  fieldset(T('stamp'),
    h('p', { class: 'lp-help' }, T('stampHelp')),
    h('div', { class: 'lp-row' },
      field(T('sides'), sidesSel),
      keep(numberField(T('width'), () => settings.stamp.width, (v) => { settings.stamp.width = v; save(); }, { min: 8, max: 400 })),
      keep(numberField(T('turnBy'), () => settings.stamp.turn, (v) => { settings.stamp.turn = v; save(); }, { min: -360, max: 360, step: 5 }))),
    keep(checkField(T('follow'), () => settings.stamp.follow, (v) => { settings.stamp.follow = v; save(); })),
    keep(checkField(T('ring'), () => settings.stamp.ring, (v) => { settings.stamp.ring = v; save(); }))),
  fieldset(T('others'),
    h('p', { class: 'lp-help' }, T('othersHelp')),
    keep(numberField(T('size'), () => settings.size, (v) => { settings.size = v; recomputeSetting(); }, { min: 10, max: 300 })),
    h('div', { class: 'lp-buttons', role: 'group', 'aria-label': T('layout') },
      h('span', { class: 'lp-buttons-label', 'aria-hidden': 'true' }, T('layout')),
      ['rows', 'columns', 'organic'].map((k) => btn(T(`layout.${k}`), () => commit(E.layout(design, shape, k, editOpts(), random()))))),
    h('div', { class: 'lp-buttons' }, btn(T('fill'), () => commit(E.fill(design, shape, editOpts(), random())))),
    keep(checkField(T('autoFill'), () => settings.autoFill, (v) => { settings.autoFill = v; save(); }))),
  fieldset(T('symmetry'),
    h('div', { class: 'lp-row' },
      keep(numberField(T('repeat'), () => settings.sym.n, (v) => { settings.sym.n = Math.round(v); recomputeSetting(); }, { min: 1, max: 24 }))),
    keep(checkField(T('mirror'), () => settings.sym.mirror, (v) => { settings.sym.mirror = v; recomputeSetting(); }))),
  keep(checkField(T('solid'), () => settings.solid, (v) => { settings.solid = v; save(); showMesh(); })),
  keep(checkField(T('labels'), () => settings.labels, (v) => { settings.labels = v; save(); showLabels(); })),
  h('div', { class: 'lp-buttons' },
    btn(T('clearStamps'), () => commit(withFill({ ...design, panels: [] }))),
    btn(T('startOver'), async () => {
      if (await confirmDialog({ title: T('startOverTitle'), body: T('startOverBody'), confirmLabel: T('startOver') })) commit(freshDesign());
    })),
);

// Shape tab
let shapeBase = null;
const profileEditor = createProfileEditor({
  label: T('profile'),
  hint: T('profileHelp'),
  pointLabel: (i, n, d, y) => T('point', { i, n, d, y }),
  onChange(pts, final) {
    if (!shapeBase) shapeBase = design;
    const next = { ...design, shape: cleanProfile({ ...design.shape, pts }) };
    if (final) {
      const base = shapeBase;
      shapeBase = null;
      commit(next, base);
    } else {
      design = next;
      setShape();
      view.setMesh(null);
    }
  },
});
const shapeFields = [];
const scaleProfile = (fr, fy) => {
  const minY = Math.min(...design.shape.pts.map((p) => p[1]));
  commit({ ...design, shape: cleanProfile({ ...design.shape, pts: design.shape.pts.map(([r, y]) => [r * fr, minY + (y - minY) * fy]) }) });
};
const extent = () => {
  const ys = design.shape.pts.map((p) => p[1]);
  return { h: Math.round(Math.max(...ys) - Math.min(...ys)), d: Math.round(2 * shape.maxR / (1 + shape.profile.depth)) };
};
const shapeTab = h('div', {},
  h('div', { class: 'lp-buttons', role: 'group', 'aria-label': T('presets') },
    h('span', { class: 'lp-buttons-label', 'aria-hidden': 'true' }, T('presets')),
    Object.keys(PRESETS).map((k) => btn(T(`preset.${k}`), () => commit({ ...design, shape: cleanProfile(structuredClone(PRESETS[k])) })))),
  h('figure', { class: 'lp-profile-wrap' }, profileEditor.el, h('figcaption', { class: 'lp-help' }, T('profileHelp'))),
  h('div', { class: 'lp-buttons' },
    btn(T('addPoint'), () => profileEditor.add()),
    btn(T('removePoint'), () => profileEditor.remove())),
  h('div', { class: 'lp-row' },
    (shapeFields[0] = numberField(T('height'), () => extent().h, (v) => scaleProfile(1, v / Math.max(1, extent().h)), { min: 20, max: 2000 })),
    (shapeFields[1] = numberField(T('diameter'), () => extent().d, (v) => scaleProfile(v / Math.max(1, extent().d), 1), { min: 30, max: 2000 }))),
  h('div', { class: 'lp-row' },
    (shapeFields[2] = numberField(T('lobes'), () => design.shape.lobes, (v) => commit({ ...design, shape: cleanProfile({ ...design.shape, lobes: Math.round(v), depth: design.shape.depth || (v ? 0.06 : 0) }) }), { min: 0, max: 24 })),
    (shapeFields[3] = numberField(T('lobeDepth'), () => Math.round(design.shape.depth * 100), (v) => commit({ ...design, shape: cleanProfile({ ...design.shape, depth: v / 100 }) }), { min: 0, max: 30 }))),
);

// Pattern tab
const refName = uid('ref');
const refRadios = ['inner', 'middle', 'outer'].map((k) => {
  const id = uid('r');
  const input = h('input', { type: 'radio', name: refName, id, value: k });
  input.checked = settings.glass.ref === k;
  input.addEventListener('change', () => { if (input.checked) { settings.glass.ref = k; recomputeSetting(); } });
  return h('div', { class: 'lp-check' }, input, h('label', { for: id }, T(`ref.${k}`)));
});
const totals = h('dl', { class: 'lp-totals' });
const checks = h('ul', { class: 'lp-checks' });
const sheet = h('div', { class: 'lp-sheet' });
const printArea = h('div', { class: 'lp-print', 'aria-hidden': 'true' });
const patternTab = h('div', {},
  fieldset(T('glass'),
    h('div', { class: 'lp-row' },
      keep(numberField(T('thickness'), () => settings.glass.thickness, (v) => { settings.glass.thickness = v; recomputeSetting(); }, { min: 0, max: 20, step: 0.1 })),
      keep(numberField(T('gap'), () => settings.glass.gap, (v) => { settings.glass.gap = v; recomputeSetting(); }, { min: 0, max: 10, step: 0.1 }, T('gapHelp')))),
    h('fieldset', { class: 'lp-radios' }, h('legend', {}, T('ref')), refRadios, h('p', { class: 'lp-help' }, T('refHelp')))),
  h('h2', { class: 'lp-h2' }, T('totals')), totals,
  h('h2', { class: 'lp-h2' }, T('check')), checks,
  h('h2', { class: 'lp-h2' }, T('sheet')),
  h('p', { class: 'lp-help' }, T('sheetHelp')),
  h('div', { class: 'lp-buttons' }, btn(T('download'), () => download(), 'btn btn-primary'), btn(T('print'), () => printPattern())),
  sheet,
);

// Tabs
const tabs = [['panels', panelsTab], ['shape', shapeTab], ['pattern', patternTab]];
const tabBtns = tabs.map(([k], i) => h('button', {
  type: 'button', role: 'tab', id: `lp-tab-${k}`, 'aria-controls': `lp-panel-${k}`, class: 'lp-tab',
  'aria-selected': String(i === 0), tabindex: i === 0 ? '0' : '-1',
  onclick: () => showTab(i),
}, T(`tab.${k}`)));
const tabPanels = tabs.map(([k, content], i) => h('div', {
  role: 'tabpanel', id: `lp-panel-${k}`, 'aria-labelledby': `lp-tab-${k}`, class: 'lp-tabpanel', tabindex: '0', hidden: i !== 0,
}, content));
let currentTab = 0;
function showTab(i, focus = false) {
  currentTab = i;
  tabBtns.forEach((b, k) => { b.setAttribute('aria-selected', String(k === i)); b.tabIndex = k === i ? 0 : -1; });
  tabPanels.forEach((p, k) => { p.hidden = k !== i; });
  if (focus) tabBtns[i].focus();
  if (tabs[i][0] === 'pattern') renderSheet();
}
const tablist = h('div', { class: 'lp-tablist', role: 'tablist', 'aria-label': T('tabs') }, tabBtns);
tablist.addEventListener('keydown', (e) => {
  const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (d) { e.preventDefault(); showTab((currentTab + d + tabs.length) % tabs.length, true); }
  if (e.key === 'Home') { e.preventDefault(); showTab(0, true); }
  if (e.key === 'End') { e.preventDefault(); showTab(tabs.length - 1, true); }
});

main.append(
  h('h1', { class: 'tool-title' }, name),
  h('p', { class: 'lp-intro' }, T('intro')),
  h('div', { class: 'lp' },
    h('section', { class: 'lp-stage', 'aria-label': T('view') },
      h('div', { class: 'lp-canvas-wrap' }, canvas, working),
      toolbar, status, viewHelp),
    h('section', { class: 'lp-side' }, tablist, tabPanels)),
  printArea,
);
setTool(settings.tool);

// Design changes --------------------------------------------------------

function withFill(d) { return settings.autoFill ? E.fill(d, shape, editOpts(), random()) : d; }

function setShape() {
  shape = buildShape(design.shape);
  view.setShape(shape);
}

function refreshFields() {
  profileEditor.set(design.shape.pts);
  shapeFields.forEach((f) => f.refresh());
  undoBtn.disabled = !past.length;
  redoBtn.disabled = !future.length;
}

function commit(next, base = design) {
  past.push(base);
  if (past.length > 60) past.shift();
  future.length = 0;
  const shapeChanged = next.shape !== design.shape;
  design = next;
  if (shapeChanged || next.shape !== base.shape) setShape();
  changed();
}
function changed() {
  refreshFields();
  save();
  requestCompute();
}
function undo() {
  if (!past.length) return;
  future.push(design);
  design = past.pop();
  setShape();
  changed();
}
function redo() {
  if (!future.length) return;
  past.push(design);
  design = future.pop();
  setShape();
  changed();
}

// Working out panels -------------------------------------------------------

let worker = null;
try {
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => onResult(e.data);
  worker.onerror = (e) => { e.preventDefault?.(); worker = null; if (busy) { busy = false; requestCompute(); } };
} catch { worker = null; }
let reqId = 0, busy = false, pending = false;
let workingTimer = 0;
function requestCompute() {
  if (busy) { pending = true; return; }
  busy = true;
  pending = false;
  // Only a result for the current design counts as ready (tests wait on this).
  delete canvas.dataset.ready;
  clearTimeout(workingTimer);
  workingTimer = setTimeout(() => { working.hidden = false; }, 250);
  const msg = {
    id: ++reqId,
    design: E.compact(design),
    settings: { size: settings.size, sym: settings.sym, glass: settings.glass },
  };
  if (worker) worker.postMessage(msg);
  else {
    setTimeout(async () => {
      const { compute } = await import('./compute.js');
      try { onResult({ id: msg.id, ...compute(msg.design, msg.settings) }); } catch (err) { onResult({ id: msg.id, error: err.message }); }
    }, 0);
  }
}
function onResult(r) {
  busy = false;
  clearTimeout(workingTimer);
  working.hidden = true;
  if (pending) requestCompute();
  if (r.error) {
    status.textContent = T('failed', { error: r.error });
    if (!busy) canvas.dataset.ready = String(r.id);
    return;
  }
  result = r;
  selected = -1;
  view.setSelected(-1);
  showMesh();
  showLabels();
  const tot = r.pattern.totals;
  const text = tot.pieces ? T('status', { pieces: tot.pieces, shapes: tot.shapes, warnings: tot.warnings }) : T('statusNone');
  if (status.textContent !== text) status.textContent = text;
  renderTotals();
  if (tabs[currentTab][0] === 'pattern') renderSheet();
  if (!busy) canvas.dataset.ready = String(r.id);
}

// The 3D view shows either the bare panels or every piece as glass of its
// real thickness, cut back for the gap, over the lead lines.
function showMesh() {
  if (!result) return;
  const r = result;
  let solids = null;
  if (settings.solid) {
    const { thickness: t, ref } = settings.glass;
    const [lo, hi] = ref === 'outer' ? [-t, 0] : ref === 'middle' ? [-t / 2, t / 2] : [0, t];
    solids = r.pattern.pieces.map((p) => {
      if (!p.cut) return null;
      const { c, e1, e2, n } = p.frame;
      const at = (o) => p.cut.map(([x, y]) => [0, 1, 2].map((k) => c[k] + e1[k] * x + e2[k] * y + n[k] * o));
      return { lo: at(lo), hi: at(hi) };
    });
  }
  view.setMesh({ verts: r.verts, faces: r.faces, warn: r.pattern.pieces.map((p) => p.warn.length > 0), solids });
}

function showLabels() {
  view.setLabels(settings.labels && result ? result.pattern.pieces.map((p) => p.label) : null);
}

const fmt = (v, d = 1) => (Math.round(v * 10 ** d) / 10 ** d).toLocaleString(undefined, { maximumFractionDigits: d });
function renderTotals() {
  if (!result) return;
  const tot = result.pattern.totals;
  const rows = [
    ['pieces', tot.pieces], ['shapes', tot.shapes],
    ['area', T('cm2', { v: fmt(tot.area / 100, 0) })],
    ['lead', T('m', { v: fmt(tot.lead / 1000, 2) })],
    ['flat', T('mm', { v: fmt(tot.flat, 2) })],
    ['drift', T('mm', { v: fmt(tot.drift, 1) })],
  ];
  totals.replaceChildren(...rows.flatMap(([k, v]) => [h('dt', {}, T(`total.${k}`)), h('dd', {}, String(v))]));
  const items = result.pattern.pieces.filter((p) => p.warn.length).slice(0, 60);
  checks.replaceChildren(...(items.length ? items.map((p) => h('li', {}, h('button', {
    type: 'button', class: 'lp-link',
    onclick: () => selectFace(p.face),
  }, T('piece', { label: p.label, issues: p.warn.map((w) => T(`warn.${w}`)).join(', ') })))) : [h('li', { class: 'lp-help' }, T('checkNone'))]));
}

function selectFace(i) {
  selected = i;
  view.setSelected(i);
  if (i >= 0 && result) {
    const p = result.pattern.pieces[i];
    status.textContent = T('selected', { label: p.label, n: result.pattern.groups[p.group].members.length });
  }
}

const svgText = () => ({
  title: T('svg.title'),
  note: T('svg.note', { t: settings.glass.thickness, g: settings.glass.gap, ref: T(`svg.ref.${settings.glass.ref}`) }),
  count: (n) => T('svg.count', { n }),
  scale: T('svg.scale'),
  page: (i, n) => T('svg.page', { i, n }),
});
const parseSvg = (s) => new DOMParser().parseFromString(s, 'image/svg+xml').documentElement;
function renderSheet() {
  if (!result) return;
  const [svg] = sheetSVG(result.pattern, svgText(), { width: 180 });
  const el = parseSvg(svg);
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', T('sheet'));
  sheet.replaceChildren(document.importNode(el, true));
}
function download() {
  if (!result) return;
  const [svg] = sheetSVG(result.pattern, svgText(), { width: 180 });
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  const a = h('a', { href: url, download: 'lamp-pattern.svg' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function printPattern() {
  if (!result) return;
  const pages = sheetSVG(result.pattern, svgText(), { width: 180, pageHeight: 230 });
  printArea.replaceChildren(...pages.map((s) => h('div', { class: 'lp-page' }, document.importNode(parseSvg(s), true))));
  window.print();
}

// Pointer and keyboard -------------------------------------------------

const deg = Math.PI / 180;
const stampPoly = (hit, dir) => {
  const { sides, width, turn, follow } = settings.stamp;
  let a = Math.PI / 2;
  if (follow && dir) {
    const f = shape.frame(hit.th, hit.t);
    a = Math.atan2(dot(dir, f.e2), dot(dir, f.e1));
  }
  return regularPolygon(sides, width, a + turn * deg);
};
const stampSpacing = () => {
  const { sides, width } = settings.stamp;
  return sides % 2 ? width / 2 + width / 2 / Math.cos(Math.PI / sides) : width;
};
const eraseRadius = () => settings.size * 0.6;

function snap(hit) {
  if (settings.tool !== 'stamp') return hit;
  const tol = (settings.stamp.width * 0.3) / Math.max(1, shape.radius(hit.th, hit.t));
  return { ...hit, th: E.snapToMirror(hit.th, settings.sym, tol) };
}

function applyAt(d, hit, dir) {
  const tool = settings.tool;
  if (tool === 'stamp') return E.stamp(d, shape, { th: hit.th, t: hit.t, poly: stampPoly(hit, dir) }, editOpts());
  if (tool === 'seed') return E.addSeed(d, shape, hit.th, hit.t, editOpts());
  if (tool === 'erase') return E.erase(d, shape, hit.th, hit.t, eraseRadius(), editOpts());
  return d;
}

let stroke = null;
function startStroke(hit) {
  stroke = { base: design, pts: [snap(hit)] };
  design = applyAt(design, stroke.pts[0], null);
  strokeOverlay();
  requestCompute();
}
function extendStroke(hit) {
  const last = stroke.pts[stroke.pts.length - 1];
  const P = shape.point(last.th, last.t), Q = shape.point(hit.th, hit.t), d = dist(P, Q);
  const spacing = settings.tool === 'stamp' ? stampSpacing() : settings.tool === 'seed' ? settings.size * 0.8 : eraseRadius() * 0.5;
  if (d < spacing) return;
  let dth = hit.th - last.th;
  if (dth > Math.PI) dth -= TAU; else if (dth < -Math.PI) dth += TAU;
  const f = spacing / d;
  const next = snap({ th: (((last.th + dth * f) % TAU) + TAU) % TAU, t: last.t + (hit.t - last.t) * f });
  stroke.pts.push(next);
  if (settings.tool === 'stamp' && stroke.pts.length === 2 && settings.stamp.follow) {
    // The first stamp now knows which way the stroke goes: redo it lined up.
    const dir = sub(shape.point(next.th, next.t), P);
    design = applyAt(applyAt(stroke.base, last, dir), next, dir);
  } else {
    const prev = stroke.pts[stroke.pts.length - 2];
    design = applyAt(design, next, sub(shape.point(next.th, next.t), shape.point(prev.th, prev.t)));
  }
  strokeOverlay();
  requestCompute();
  if (d - spacing >= spacing) extendStroke(hit);
}
function endStroke() {
  const base = stroke.base;
  stroke = null;
  view.setOverlays([]);
  if (design === base) return;
  const next = withFill(design);
  design = base;
  commit(next, base);
}
function cancelStroke() {
  if (!stroke) return;
  design = stroke.base;
  stroke = null;
  view.setOverlays([]);
  requestCompute();
}

// Outlines of what the tool would do at a point (all symmetric copies).
function previewAt(hit) {
  if (!hit || settings.tool === 'turn') return [];
  hit = snap(hit);
  const out = [];
  for (const im of E.images(hit.th, settings.sym)) {
    if (settings.tool === 'stamp') {
      let poly = stampPoly(hit, null);
      if (im.mirror) poly = poly.map(([x, y]) => [-x, y]).reverse();
      out.push({ pts: buildPanel(shape, { th: im.th, t: hit.t, poly }).corners, dash: out.length > 0 });
    } else {
      const f = shape.frame(im.th, hit.t), r = settings.tool === 'erase' ? eraseRadius() : settings.size / 2;
      const pts = Array.from({ length: 28 }, (_, k) => add(f.p, add(mul(f.e1, r * Math.cos((k * TAU) / 28)), mul(f.e2, r * Math.sin((k * TAU) / 28)))));
      out.push({ pts, dash: settings.tool === 'erase' || out.length > 0 });
    }
  }
  return out;
}
function strokeOverlay() {
  if (settings.tool !== 'stamp') { view.setOverlays([]); return; }
  const fresh = design.panels.slice(-E.images(0, settings.sym).length * stroke.pts.length);
  view.setOverlays(fresh.map((p) => ({ pts: buildPanel(shape, p).corners })));
}

const pointers = new Map();
let orbit = null;
canvas.addEventListener('pointerdown', (e) => {
  canvas.focus({ preventScroll: true });
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size >= 2) {
    cancelStroke();
    const [a, b] = [...pointers.values()];
    orbit = { pinch: true, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
    return;
  }
  if (e.button === 1 || e.button === 2 || e.shiftKey || settings.tool === 'turn') {
    orbit = { x: e.clientX, y: e.clientY, moved: 0 };
    return;
  }
  if (e.button !== 0) return;
  const hit = view.pickClient(e.clientX, e.clientY);
  if (hit) startStroke(hit);
  else orbit = { x: e.clientX, y: e.clientY, moved: 0 };
});
canvas.addEventListener('pointermove', (e) => {
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (orbit?.pinch && pointers.size >= 2) {
    const [a, b] = [...pointers.values()];
    const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2, d = Math.hypot(a.x - b.x, a.y - b.y);
    view.orbit((x - orbit.x) * 0.008, (y - orbit.y) * 0.008);
    if (orbit.d > 10 && d > 10) view.zoom(orbit.d / d);
    Object.assign(orbit, { x, y, d });
  } else if (orbit) {
    view.orbit((e.clientX - orbit.x) * 0.008, (e.clientY - orbit.y) * 0.008);
    orbit.moved += Math.abs(e.clientX - orbit.x) + Math.abs(e.clientY - orbit.y);
    orbit.x = e.clientX; orbit.y = e.clientY;
  } else if (stroke) {
    const hit = view.pickClient(e.clientX, e.clientY);
    if (hit) extendStroke(hit);
  } else if (e.pointerType !== 'touch') {
    view.setOverlays(previewAt(view.pickClient(e.clientX, e.clientY)));
  }
});
const pointerEnd = (e) => {
  pointers.delete(e.pointerId);
  if (stroke) endStroke();
  if (orbit && !orbit.pinch && orbit.moved < 4 && settings.tool === 'turn') selectFace(view.faceAt(e.clientX, e.clientY));
  if (!pointers.size) orbit = null;
};
canvas.addEventListener('pointerup', pointerEnd);
canvas.addEventListener('pointercancel', (e) => { cancelStroke(); pointerEnd(e); });
canvas.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch' && !stroke) view.setOverlays([]); });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('wheel', (e) => { e.preventDefault(); view.zoom(Math.exp(e.deltaY * 0.0015)); }, { passive: false });

canvas.addEventListener('focus', () => { if (!pointers.size) { view.setFocusMark(true); view.setOverlays(previewAt(view.pickCentre())); } });
canvas.addEventListener('blur', () => { view.setFocusMark(false); view.setOverlays([]); });
canvas.addEventListener('keydown', (e) => {
  const turn = { ArrowLeft: [-0.15, 0], ArrowRight: [0.15, 0], ArrowUp: [0, -0.12], ArrowDown: [0, 0.12] }[e.key];
  if (turn) { e.preventDefault(); view.orbit(...turn); }
  else if (e.key === '+' || e.key === '=') { e.preventDefault(); view.zoom(0.85); }
  else if (e.key === '-' || e.key === '_') { e.preventDefault(); view.zoom(1 / 0.85); }
  else if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    const hit = view.pickCentre();
    if (settings.tool === 'turn') { selectFace(view.faceAt(...centreClient())); return; }
    if (hit) { startStroke(hit); endStroke(); }
  } else return;
  view.setOverlays(previewAt(view.pickCentre()));
});
const centreClient = () => { const r = canvas.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };

document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  if (e.target.closest?.('input, select, textarea, dialog')) return;
  const k = e.key.toLowerCase();
  if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
  else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); redo(); }
});

// Start ------------------------------------------------------------------

setShape();
refreshFields();
requestCompute();
