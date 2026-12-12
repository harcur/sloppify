// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

import { initPage, guardStore } from '../../shared/page.js';
import { extendStrings, t } from '../../shared/i18n.js';
import { h } from '../../shared/dom.js';
import { openStore } from '../../shared/storage.js';
import { confirmDialog } from '../../shared/dialog.js';
import { optionsSheet } from '../../shared/sheet.js';
import { icon } from '../../shared/icons.js';
import { strings } from './strings.js';
import { PRESETS, buildShape, cleanProfile, regularPolygon, buildPanel, TAU, dot, sub, add, mul, dist, cross } from './shape.js';
import * as E from './edit.js';
import { createView } from './view.js';
import { createProfileEditor } from './profile.js';
import { sheetSVG, buildPattern } from './pattern.js';
import { computeMesh, drift } from './compute.js';

extendStrings(strings);

const TOOL_ID = 'lamp-panels';
const name = t(`${TOOL_ID}.name`);
const T = (k, v) => t(`${TOOL_ID}.${k}`, v);
const SOURCE_PATH = 'tools/lamp-panels/';
const { main } = initPage({ toolId: TOOL_ID, toolName: name, license: 'MIT', sourcePath: SOURCE_PATH, app: true });

// Saved: the design (shape, stamped panels, seed points) and the settings.
const store = openStore(TOOL_ID, { version: 1 });
const saving = await guardStore(store, name);

// Settings ------------------------------------------------------------

const TOOLS = ['select', 'stamp', 'draw', 'sculpt', 'seed', 'erase'];
const SCULPT_MODES = ['raise', 'lower', 'smooth'];
const DEFAULTS = {
  tool: 'stamp', size: 45, autoFill: true, labels: false, solid: true,
  sym: { n: 6, mirror: true },
  stamp: { sides: 6, width: 60, turn: 0, follow: true },
  hole: false,
  curve: false,
  sculpt: { mode: 'raise', radius: 60, strength: 2 },
  erase: { radius: 30 },
  glass: { thickness: 3, gap: 1, ref: 'inner', round: 4, fit: 1.5 },
};
const num = (v, lo, hi, d) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
function cleanSettings(s) {
  const o = s && typeof s === 'object' ? s : {};
  const st = o.stamp || {}, g = o.glass || {}, sy = o.sym || {}, sc = o.sculpt || {};
  return {
    tool: TOOLS.includes(o.tool) ? o.tool : o.tool === 'turn' ? 'select' : DEFAULTS.tool,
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
    },
    sculpt: {
      mode: SCULPT_MODES.includes(sc.mode) ? sc.mode : DEFAULTS.sculpt.mode,
      radius: num(sc.radius, 10, 400, DEFAULTS.sculpt.radius),
      strength: num(sc.strength, 0.2, 20, DEFAULTS.sculpt.strength),
    },
    erase: { radius: num((o.erase || {}).radius, 5, 300, DEFAULTS.erase.radius) },
    hole: o.hole === true,
    curve: o.curve === true,
    glass: {
      thickness: num(g.thickness, 0, 20, DEFAULTS.glass.thickness),
      gap: num(g.gap, 0, 10, DEFAULTS.glass.gap),
      ref: ['inner', 'middle', 'outer'].includes(g.ref) ? g.ref : DEFAULTS.glass.ref,
      round: num(g.round, 0, 20, DEFAULTS.glass.round),
      fit: num(g.fit, 0, 5, DEFAULTS.glass.fit),
    },
  };
}
let settings = cleanSettings(saving ? store.get('settings') : null);
const editOpts = () => ({ sym: settings.sym, size: settings.size });

function freshDesign(profile = PRESETS.dome) {
  const shapeDef = cleanProfile(profile);
  const s = buildShape(shapeDef);
  return E.layout({ shape: shapeDef, panels: [], seeds: [] }, s, 'rows', editOpts());
}

let design = saving ? E.cleanDesign(store.get('design'), null) : null;
if (!design || !design.shape) design = freshDesign();
design.shape = cleanProfile(design.shape);
let shape = buildShape(design.shape);
const past = [], future = [];
let result = null, selected = -1;
// The stamped panel or seed being edited, found again by where it is.
let sel = null; // { kind: 'panel' | 'seed', th, t, corner }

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
const fmt = (v, d = 1) => (Math.round(v * 10 ** d) / 10 ** d).toLocaleString(undefined, { maximumFractionDigits: d });
// A slider for brush sizes and the like: changes apply as it moves, and the
// value shows beside the label.
function sliderField(label, get, set, { min, max, step = 1, unit = '' }) {
  const id = uid('s');
  const input = h('input', { type: 'range', id, min, max, step, value: get() });
  const out = h('output', { for: id, class: 'lp-slider-value' });
  const show = () => { out.textContent = `${fmt(get(), step < 1 ? 1 : 0)}${unit ? ` ${unit}` : ''}`; };
  input.addEventListener('input', () => { set(+input.value); show(); });
  const el = h('div', { class: 'lp-field lp-slider' }, h('div', { class: 'lp-slider-head' }, h('label', { for: id }, label), out), input);
  el.refresh = () => { input.value = get(); show(); };
  show();
  return el;
}
// A row of choices, one tap each (radio buttons drawn as a segmented bar).
function segField(legend, options, get, set) {
  const name = uid('seg');
  const inputs = options.map(([value, text]) => {
    const id = uid('o');
    const input = h('input', { type: 'radio', name, id, value: String(value), class: 'lp-seg-input' });
    input.addEventListener('change', () => { if (input.checked) set(value); });
    return [input, h('label', { for: id, class: 'lp-seg-label' }, text)];
  });
  const el = h('fieldset', { class: 'lp-seg' }, h('legend', {}, legend), h('div', { class: 'lp-seg-row' }, inputs.flat()));
  el.refresh = () => inputs.forEach(([i]) => { i.checked = i.value === String(get()); });
  el.refresh();
  return el;
}
const btn = (label, onclick, cls = 'btn') => h('button', { type: 'button', class: cls, onclick }, label);
const fieldset = (legend, ...kids) => h('fieldset', { class: 'lp-group' }, h('legend', {}, legend), ...kids);

// Icons: stroke drawings on a 24px grid, static markup only.
const ICONS = {
  select: '<path d="M6 3l13 7-6 2-2.5 6z"/>',
  stamp: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/>',
  sculpt: '<path d="M3 17c3 0 4.5-7 9-7s6 7 9 7"/><path d="M3 21h18M12 3v4M9.5 5.5L12 3l2.5 2.5"/>',
  draw: '<path d="M5 19L8 5l11 5-4 9z"/><path d="M5 19h.01M8 5h.01M19 10h.01M15 19h.01" stroke-width="4" stroke-linecap="round"/>',
  seed: '<path d="M4 4h16v16H4z"/><path d="M12 8v8M8 12h8"/>',
  erase: '<path d="M9 20h11M4 15l8-9 7 6-7 8H8z"/>',
  fill: '<path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3z"/><path d="M14 14h7v7h-7z" stroke-dasharray="2 2"/>',
  undo: '<path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3"/>',
  redo: '<path d="M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3" stroke-linecap="round"/>',
  left: '<path d="M4 4v6h6"/><path d="M4.5 10A8 8 0 1 1 6 17"/>',
  right: '<path d="M20 4v6h-6"/><path d="M19.5 10A8 8 0 1 0 18 17"/>',
  smaller: '<path d="M4 4h16v16H4z"/><path d="M8 12h8"/>',
  bigger: '<path d="M4 4h16v16H4z"/><path d="M12 8v8M8 12h8"/>',
  out: '<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>',
  in: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
  addCorner: '<path d="M4 19L11 6l7 13z"/><path d="M18 3v6M15 6h6"/>',
  removeCorner: '<path d="M4 19L11 6l7 13z"/><path d="M15 6h6"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  done: '<path d="M5 12l5 5 9-10"/>',
  multi: '<path d="M3 3h8v8H3zM13 13h8v8h-8z"/><path d="M17 3v6M14 6h6"/>',
  freeze: '<path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9"/><path d="M9.5 4.5L12 7l2.5-2.5M9.5 19.5L12 17l2.5 2.5"/>',
  keys: '<path d="M2 6h20v12H2z"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" stroke-linecap="round"/>',
};
const ico = (n) => {
  if (!ICONS[n]) return icon(n);
  const tpl = document.createElement('template');
  tpl.innerHTML = `<svg class="icon lp-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[n]}</svg>`;
  return tpl.content.firstElementChild;
};
// A tool button: icon with a short caption under it; the full name and key on hover.
const toolBtn = (n, cap, title, keys, attrs = {}) => h('button', {
  type: 'button', class: 'lp-tool', title, 'aria-label': title, 'aria-keyshortcuts': keys, ...attrs,
}, ico(n), h('span', { class: 'lp-cap', 'aria-hidden': 'true' }, cap));
const ctxBtn = (n, label, keys, onclick) => h('button', {
  type: 'button', class: 'lp-ctx-btn', 'aria-label': label, title: label, 'aria-keyshortcuts': keys, onclick,
}, ico(n));

// View and tools
const canvas = h('canvas', {
  class: 'lp-canvas', tabindex: '0', role: 'application',
  'aria-label': T('view'), 'aria-describedby': 'lp-view-help',
});
const view = createView(canvas);
const viewHelp = h('p', { class: 'lp-help lp-view-help', id: 'lp-view-help' }, T('viewHelp'));
const status = h('p', { class: 'lp-state', role: 'status' }, name);
const TOOL_KEYS = { select: 'v', stamp: 's', draw: 'd', sculpt: 'b', seed: 'a', erase: 'e' };
const toolBtns = TOOLS.map((k) => toolBtn(k, T(`cap.${k}`), T(`tool.${k}`), TOOL_KEYS[k], {
  'data-tool': k, 'aria-pressed': String(settings.tool === k), onclick: () => toolClick(k),
}));
const fillBtn = toolBtn('fill', T('cap.fill'), T('fillTitle'), 'f', { onclick: () => fillAll() });
const undoBtn = toolBtn('undo', T('cap.undo'), T('undoTitle'), 'Control+Z', { onclick: () => undo() });
const redoBtn = toolBtn('redo', T('cap.redo'), T('redoTitle'), 'Control+Y', { onclick: () => redo() });
const moreBtn = toolBtn('more', T('cap.more'), T('moreTitle'), '', { class: 'lp-tool lp-mob', 'aria-haspopup': 'dialog', onclick: () => optSheet.open() });
const toolbar = h('div', { class: 'lp-tools', role: 'toolbar', 'aria-label': T('tools') }, toolBtns, fillBtn, undoBtn, redoBtn, moreBtn);
const optSheet = optionsSheet({ title: T('options'), sourcePath: SOURCE_PATH, returnFocus: moreBtn });
document.body.append(optSheet.sheet);

// The selected panel's own toolbar, over the view.
const ctxInfo = h('span', { class: 'lp-ctx-info' });
const ctxPanel = [
  ctxBtn('left', T('ctx.left'), 'Shift+R', () => editSel({ turn: -1 })),
  ctxBtn('right', T('ctx.right'), 'R', () => editSel({ turn: 1 })),
  ctxBtn('smaller', T('ctx.smaller'), '[', () => editSel({ scale: 1 / 1.1 })),
  ctxBtn('bigger', T('ctx.bigger'), ']', () => editSel({ scale: 1.1 })),
  ctxBtn('in', T('ctx.in'), 'PageDown', () => editSel({ push: -1 })),
  ctxBtn('out', T('ctx.out'), 'PageUp', () => editSel({ push: 1 })),
  ctxBtn('addCorner', T('ctx.addCorner'), 'N', () => editSel({ addCorner: true })),
  ctxBtn('removeCorner', T('ctx.removeCorner'), 'Delete', () => editSel({ removeCorner: true })),
];
const ctxFreeze = ctxBtn('freeze', T('ctx.freeze'), 'K', () => freezeSel());
const ctxMulti = ctxBtn('multi', T('ctx.multi'), 'Control+Click', () => { multiMode = !multiMode; showSelection(); announce(T(multiMode ? 'multiOn' : 'multiOff')); });
const ctxBar = h('div', { class: 'lp-ctx', role: 'toolbar', 'aria-label': T('ctx.label'), hidden: true },
  ctxInfo, ctxPanel, ctxFreeze, ctxMulti,
  ctxBtn('trash', T('ctx.delete'), 'Delete', () => deleteSel()),
  ctxBtn('done', T('ctx.done'), 'Escape', () => { multiMode = false; select(null); canvas.focus(); }));

// What the current tool does, and its settings.
const fields = [];
const keep = (el) => { fields.push(el); return el; };
const drawFinish = btn(T('draw.finish'), () => finishDraw(), 'btn btn-primary');
const drawBack = btn(T('draw.back'), () => { drawPts.pop(); drawOverlay(); });
const drawCancel = btn(T('draw.cancel'), () => cancelDraw());
const makesField = () => keep(segField(T('makes'), [[false, T('makes.glass')], [true, T('makes.hole')]], () => settings.hole, (v) => setHole(v)));
const toolOpts = {
  select: h('div', {}, h('p', { class: 'lp-help' }, T('help.select'))),
  stamp: h('div', {},
    h('p', { class: 'lp-help' }, T('help.stamp')),
    makesField(),
    keep(segField(T('sides'), Array.from({ length: 10 }, (_, i) => [i + 3, String(i + 3)]), () => settings.stamp.sides, (v) => { settings.stamp.sides = v; save(); centreOverlay(); })),
    keep(sliderField(T('width'), () => settings.stamp.width, (v) => { settings.stamp.width = v; save(); }, { min: 8, max: 400 })),
    keep(sliderField(T('turnBy'), () => settings.stamp.turn, (v) => { settings.stamp.turn = v; save(); }, { min: -180, max: 180, step: 5 })),
    keep(checkField(T('follow'), () => settings.stamp.follow, (v) => { settings.stamp.follow = v; save(); }))),
  draw: h('div', {}, h('p', { class: 'lp-help' }, T('help.draw')), makesField(),
    keep(segField(T('outline'), [[false, T('outline.corners')], [true, T('outline.curves')]], () => settings.curve, (v) => { settings.curve = v; save(); drawOverlay(); })),
    h('div', { class: 'lp-buttons' }, drawFinish, drawBack, drawCancel)),
  sculpt: h('div', {},
    h('p', { class: 'lp-help' }, T('help.sculpt')),
    keep(segField(T('sculpt.mode'), SCULPT_MODES.map((k) => [k, T(`sculpt.${k}`)]), () => settings.sculpt.mode, (v) => { settings.sculpt.mode = v; save(); })),
    keep(sliderField(T('sculpt.radius'), () => settings.sculpt.radius, (v) => { settings.sculpt.radius = v; save(); }, { min: 10, max: 400, step: 5 })),
    keep(sliderField(T('sculpt.strength'), () => settings.sculpt.strength, (v) => { settings.sculpt.strength = v; save(); }, { min: 0.2, max: 20, step: 0.2 })),
    h('div', { class: 'lp-buttons' }, btn(T('sculpt.flatten'), () => flattenSculpt()))),
  seed: h('div', {}, h('p', { class: 'lp-help' }, T('help.seed'))),
  erase: h('div', {},
    h('p', { class: 'lp-help' }, T('help.erase')),
    keep(sliderField(T('eraseSize'), () => settings.erase.radius, (v) => { settings.erase.radius = v; save(); }, { min: 5, max: 300, step: 5 }))),
};
const toolTitle = h('h2', { class: 'lp-h2 lp-tool-title' });
const toolPanel = h('section', { class: 'lp-tool-opts', 'aria-labelledby': 'lp-tool-title' }, toolTitle, Object.values(toolOpts));
toolTitle.id = 'lp-tool-title';

function setTool(k) {
  if (popTool && popTool !== k) closePop();
  if (k !== 'draw') cancelDraw(true);
  if (k !== 'select') select(null);
  settings.tool = k;
  toolBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === k)));
  for (const [n, el] of Object.entries(toolOpts)) el.hidden = n !== k;
  toolTitle.textContent = T(`tool.${k}`);
  canvas.dataset.tool = k;
  view.setOverlays(restOverlays());
  showSelection();
  save();
}

// Phones: holding a tool (or tapping the tool already in use) opens its
// settings in a small popup over the tool bar, so a brush size is one
// gesture away rather than in the options sheet.
const popTitle = h('h2', { class: 'lp-h2 lp-pop-title', id: 'lp-pop-title' });
const popBody = h('div', { class: 'lp-pop-body' });
const pop = h('div', { class: 'lp-pop', role: 'dialog', 'aria-labelledby': 'lp-pop-title', tabindex: '-1', hidden: true },
  h('div', { class: 'lp-pop-head' }, popTitle,
    h('button', { type: 'button', class: 'lp-pop-close', 'aria-label': T('pop.close'), onclick: () => closePop(true) }, ico('done'))),
  popBody);
let popTool = null, popHome = null;
function openPop(k) {
  closePop();
  const el = toolOpts[k];
  popTool = k;
  popHome = el.nextSibling;
  popTitle.textContent = T(`tool.${k}`);
  pop.classList.toggle('lp-pop-plain', !el.querySelector('input, button'));
  el.hidden = false;
  popBody.append(el);
  pop.hidden = false;
  toolBtns.forEach((b) => b.setAttribute('aria-expanded', String(b.dataset.tool === k)));
  pop.focus({ preventScroll: true });
}
function closePop(refocus = false) {
  if (!popTool) return;
  const k = popTool, el = toolOpts[k];
  toolPanel.insertBefore(el, popHome);
  el.hidden = settings.tool !== k;
  popTool = null;
  pop.hidden = true;
  toolBtns.forEach((b) => b.setAttribute('aria-expanded', 'false'));
  if (refocus) toolBtns.find((b) => b.dataset.tool === k)?.focus();
}
const hasPop = () => narrow.matches;
let held = null; // the tool whose button is being held down
function toolClick(k) {
  if (held === 'opened') { held = null; return; }
  if (hasPop() && settings.tool === k) { if (popTool === k) closePop(); else openPop(k); return; }
  closePop();
  setTool(k);
}
toolBtns.forEach((b) => {
  const k = b.dataset.tool;
  let timer = 0;
  const cancel = () => { clearTimeout(timer); timer = 0; };
  b.addEventListener('pointerdown', (e) => {
    if (!hasPop() || e.button !== 0) return;
    held = null;
    timer = setTimeout(() => { timer = 0; held = 'opened'; setTool(k); openPop(k); navigator.vibrate?.(10); }, 450);
  });
  b.addEventListener('pointerup', cancel);
  b.addEventListener('pointerleave', cancel);
  b.addEventListener('pointercancel', cancel);
  b.addEventListener('contextmenu', (e) => e.preventDefault());
});
pop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePop(true); } });
// A tap anywhere else closes it (and still does what the tap does).
document.addEventListener('pointerdown', (e) => {
  if (popTool && !pop.contains(e.target) && !e.target.closest?.('.lp-tool')) closePop();
}, true);

// Panels tab
const recomputeSetting = () => { save(); requestCompute(); };

const panelsTab = h('div', {},
  fieldset(T('others'),
    h('p', { class: 'lp-help' }, T('othersHelp')),
    keep(numberField(T('size'), () => settings.size, (v) => { settings.size = v; recomputeSetting(); }, { min: 10, max: 300 })),
    h('div', { class: 'lp-buttons', role: 'group', 'aria-label': T('layout') },
      h('span', { class: 'lp-buttons-label', 'aria-hidden': 'true' }, T('layout')),
      ['rows', 'columns', 'organic'].map((k) => btn(T(`layout.${k}`), () => commit(E.layout(design, shape, k, editOpts()))))),
    h('div', { class: 'lp-buttons' }, btn(T('fill'), () => fillAll())),
    keep(checkField(T('autoFill'), () => settings.autoFill, (v) => { settings.autoFill = v; save(); }))),
  fieldset(T('symmetry'),
    h('div', { class: 'lp-row' },
      keep(numberField(T('repeat'), () => settings.sym.n, (v) => { settings.sym.n = Math.round(v); recomputeSetting(); }, { min: 1, max: 24 }))),
    keep(checkField(T('mirror'), () => settings.sym.mirror, (v) => { settings.sym.mirror = v; recomputeSetting(); }))),
  keep(checkField(T('solid'), () => settings.solid, (v) => { settings.solid = v; save(); showMesh(); })),
  keep(checkField(T('labels'), () => settings.labels, (v) => { settings.labels = v; save(); showLabels(); })),
  h('div', { class: 'lp-buttons' },
    btn(T('clearStamps'), () => commit(E.fill({ ...design, panels: [] }, shape, editOpts()))),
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
    btn(T('removePoint'), () => profileEditor.remove()),
    btn(T('sculpt.flatten'), () => flattenSculpt())),
  h('p', { class: 'lp-help' }, T('sculptHelp')),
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
      keep(numberField(T('gap'), () => settings.glass.gap, (v) => { settings.glass.gap = v; recomputeSetting(); }, { min: 0, max: 10, step: 0.1 }, T('gapHelp'))),
      keep(numberField(T('round'), () => settings.glass.round, (v) => { settings.glass.round = v; recomputeSetting(); }, { min: 0, max: 20, step: 0.5 }, T('roundHelp'))),
      keep(numberField(T('fit'), () => settings.glass.fit, (v) => { settings.glass.fit = v; recomputeSetting(); }, { min: 0, max: 5, step: 0.5 }, T('fitHelp')))),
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

// Keyboard shortcuts, listed in a dialog (? opens it).
const KEYS = ['tools', 'fill', 'hole', 'sculpt', 'sides', 'size', 'turn', 'move', 'push', 'corner', 'addCorner', 'multi', 'delete', 'escape', 'draw', 'view', 'zoom', 'toggles', 'undo', 'help'];
const keysDialog = h('dialog', { class: 'dialog lp-keys', 'aria-labelledby': 'lp-keys-title' },
  h('h2', { class: 'dialog-title', id: 'lp-keys-title' }, T('keys.title')),
  h('dl', { class: 'lp-keys-list' }, KEYS.flatMap((k) => [h('dt', {}, T(`kk.${k}`)), h('dd', {}, T(`kd.${k}`))])),
  h('div', { class: 'dialog-actions' }, h('span', { class: 'dialog-spacer' }), h('button', { type: 'button', class: 'btn btn-primary', onclick: () => keysDialog.close() }, T('keys.close'))));
document.body.append(keysDialog);
const keysBtn = h('button', { type: 'button', class: 'btn lp-keys-btn', 'aria-keyshortcuts': '?', onclick: () => keysDialog.showModal() }, ico('keys'), T('keys.open'));

const introEl = h('p', { class: 'lp-help lp-intro' }, T('intro'));
const side = h('div', { class: 'lp-side' });
const settingsEl = h('section', { class: 'lp-settings', 'aria-label': T('tabs') }, tablist, tabPanels);
const stage = h('section', { class: 'lp-stage', 'aria-label': T('view') },
  h('div', { class: 'lp-canvas-wrap' }, canvas, ctxBar), viewHelp);
main.classList.add('lp-main');
main.append(h('h1', { class: 'tool-title' }, name), status, h('div', { class: 'lp' }, side, stage), printArea);

// Phones: the tools sit in a row at the bottom and everything else goes in the
// options sheet; on wider screens it's all in the side panel.
const narrow = matchMedia('(max-width: 719px)');
function arrange() {
  if (narrow.matches) {
    optSheet.body.prepend(toolPanel, settingsEl, keysBtn, introEl);
    main.insertBefore(toolbar, printArea);
    main.insertBefore(pop, toolbar);
  } else {
    closePop();
    pop.remove();
    optSheet.close();
    side.append(toolbar, toolPanel, settingsEl, keysBtn, introEl);
  }
}
narrow.addEventListener('change', arrange);
arrange();

// Design changes --------------------------------------------------------

// Points where the design changed (with their symmetric copies): filling
// after a change only moves the panels near them.
const aroundOf = (list) => list.flatMap((q) => E.images(q.th, settings.sym).map((im) => shape.point(im.th, q.t)));
function withFill(d, changedAt) {
  return settings.autoFill ? E.fill(d, shape, editOpts(), { around: aroundOf(changedAt) }) : d;
}
function fillAll() {
  commit(E.fill(design, shape, editOpts()));
  announce(T('filled'));
}

function flattenSculpt() {
  if (!design.shape.sculpt) return;
  const { sculpt, ...rest } = design.shape;
  commit({ ...design, shape: rest });
  announce(T('sculpt.flattened'));
}

function setShape() {
  shape = buildShape(design.shape);
  view.setShape(shape);
}

function refreshFields() {
  fields.forEach((f) => f.refresh());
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
  showSelection();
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

// The mesh and pattern are redone right away, once a frame while anything
// changes, so what you see always follows the pointer. The cutting sheet
// waits until editing pauses.
let rev = 0, computeFrame = 0, sheetTimer = 0;
function requestCompute() {
  rev++;
  // Only a result for the current design counts as ready (tests wait on this).
  delete canvas.dataset.ready;
  if (!computeFrame) computeFrame = requestAnimationFrame(runCompute);
}
function runCompute() {
  computeFrame = 0;
  const id = rev;
  let r;
  try {
    const st = { size: settings.size, sym: settings.sym, glass: settings.glass };
    const mesh = computeMesh(design, st, shape);
    const pattern = buildPattern(mesh, settings.glass);
    pattern.totals.drift = drift(shape, mesh);
    r = { verts: mesh.verts, faces: mesh.faces, edgeOrbs: mesh.edgeOrbs, pattern };
  } catch (err) {
    status.textContent = T('failed', { error: err.message });
    canvas.dataset.ready = String(id);
    return;
  }
  result = r;
  if (selected >= r.faces.length) selected = -1;
  view.setSelected(selected);
  showMesh();
  showLabels();
  showSelection();
  const tot = r.pattern.totals;
  const text = tot.pieces ? T('status', { pieces: tot.pieces, shapes: tot.shapes, warnings: tot.warnings }) : T('statusNone');
  if (!drag && !stroke && status.textContent !== text) status.textContent = text;
  clearTimeout(sheetTimer);
  sheetTimer = setTimeout(() => {
    renderTotals();
    if (tabs[currentTab][0] === 'pattern') renderSheet();
  }, drag || stroke ? 400 : 0);
  canvas.dataset.ready = String(id);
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

function selectFace(i, quiet = false) {
  selected = i;
  view.setSelected(i);
  if (i >= 0 && result && !quiet) {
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
const eraseRadius = () => settings.erase.radius;
const angleDiff = (a, b) => { let d = a - b; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU; return d; };

function snap(hit, width = settings.stamp.width) {
  const tol = (width * 0.3) / Math.max(1, shape.radius(hit.th, hit.t));
  return { ...hit, th: E.snapToMirror(hit.th, settings.sym, tol) };
}
function announce(text) { status.textContent = text; }

// Stamp and Draw make glass, or holes: places with no glass at all.
function setHole(v) {
  settings.hole = v;
  save();
  refreshFields();
  announce(T(v ? 'holeNow' : 'glassNow'));
}

// Stamp, Add panel and Erase work in strokes: press, drag, let go.
function applyAt(d, hit, dir) {
  const tool = settings.tool;
  if (tool === 'stamp') return E.stamp(d, shape, { th: hit.th, t: hit.t, poly: stampPoly(hit, dir), ...(settings.hole ? { hole: true } : {}) }, editOpts());
  if (tool === 'seed') return E.addSeed(d, shape, hit.th, hit.t, editOpts());
  if (tool === 'erase') return E.erase(d, shape, hit.th, hit.t, eraseRadius(), editOpts());
  if (tool === 'sculpt') return { ...d, shape: E.sculptDab(d.shape, shape, hit.th, hit.t, settings.sculpt, settings.sym) };
  return d;
}

let stroke = null;
function startStroke(hit) {
  stroke = { base: design, pts: [settings.tool === 'stamp' ? snap(hit) : hit] };
  design = applyAt(design, stroke.pts[0], null);
  if (settings.tool === 'sculpt') setShape();
  strokeOverlay();
  requestCompute();
}
function extendStroke(hit) {
  const last = stroke.pts[stroke.pts.length - 1];
  const P = shape.point(last.th, last.t), Q = shape.point(hit.th, hit.t), d = dist(P, Q);
  const spacing = settings.tool === 'stamp' ? stampSpacing() : settings.tool === 'seed' ? settings.size * 0.9 : settings.tool === 'sculpt' ? settings.sculpt.radius * 0.25 : eraseRadius() * 0.5;
  if (d < spacing) return;
  const f = spacing / d;
  let next = { th: (((last.th + angleDiff(hit.th, last.th) * f) % TAU) + TAU) % TAU, t: last.t + (hit.t - last.t) * f };
  if (settings.tool === 'stamp') next = snap(next);
  stroke.pts.push(next);
  if (settings.tool === 'stamp' && stroke.pts.length === 2 && settings.stamp.follow) {
    // The first stamp now knows which way the stroke goes: redo it lined up.
    const dir = sub(shape.point(next.th, next.t), P);
    design = applyAt(applyAt(stroke.base, last, dir), next, dir);
  } else {
    const prev = stroke.pts[stroke.pts.length - 2];
    design = applyAt(design, next, sub(shape.point(next.th, next.t), shape.point(prev.th, prev.t)));
  }
  if (settings.tool === 'sculpt') setShape();
  strokeOverlay();
  requestCompute();
  if (d - spacing >= spacing) extendStroke(hit);
}
function endStroke() {
  const { base, pts } = stroke;
  stroke = null;
  view.setOverlays(restOverlays());
  if (design === base) return;
  // Sculpting moves the surface under the panels, not the panels.
  const next = settings.tool === 'sculpt' ? design : withFill(design, pts);
  design = base;
  commit(next, base);
}
function cancelStroke() {
  if (!stroke) return;
  const reshaped = design.shape !== stroke.base.shape;
  design = stroke.base;
  stroke = null;
  if (reshaped) setShape();
  view.setOverlays(restOverlays());
  requestCompute();
}

// Outlines of what the tool would do at a point (all symmetric copies).
function previewAt(hit) {
  if (settings.tool === 'erase') return [...eraseRing(hit), ...orbOverlays()];
  if (!hit || settings.tool === 'select' || settings.tool === 'draw') return [];
  if (settings.tool === 'stamp') hit = snap(hit);
  const out = [];
  for (const im of E.images(hit.th, settings.sym)) {
    if (settings.tool === 'stamp') {
      let poly = stampPoly(hit, null);
      if (im.mirror) poly = poly.map(([x, y]) => [-x, y]).reverse();
      out.push({ pts: buildPanel(shape, { th: im.th, t: hit.t, poly }).corners, dash: out.length > 0 });
    } else {
      const r = settings.tool === 'erase' ? eraseRadius() : settings.tool === 'sculpt' ? settings.sculpt.radius : settings.size / 2;
      out.push({ pts: circle(im.th, hit.t, r), dash: settings.tool === 'erase' || out.length > 0 });
    }
  }
  return out;
}
const eraseRing = (hit) => (hit ? E.images(hit.th, settings.sym).map((im) => ({ pts: circle(im.th, hit.t, eraseRadius()), dash: true })) : []);
const circle = (th, t, r) => {
  const f = shape.frame(th, t);
  return Array.from({ length: 28 }, (_, k) => add(f.p, add(mul(f.e1, r * Math.cos((k * TAU) / 28)), mul(f.e2, r * Math.sin((k * TAU) / 28)))));
};
function strokeOverlay() {
  if (settings.tool === 'sculpt') { view.setOverlays(previewAt(stroke.pts[stroke.pts.length - 1])); return; }
  if (settings.tool === 'erase') { view.setOverlays(previewAt(stroke.pts[stroke.pts.length - 1])); return; }
  if (settings.tool !== 'stamp') { view.setOverlays([]); return; }
  const fresh = design.panels.slice(-E.images(0, settings.sym).length * stroke.pts.length);
  view.setOverlays(fresh.map((p) => ({ pts: buildPanel(shape, p).corners })));
}

// Selecting and changing stamped panels and hand-placed panels -------------

const same = (a, b) => Math.abs(Math.sin((a.th - b.th) / 2)) < 1e-6 && Math.abs(a.t - b.t) < 1e-6;
// More orbs selected along with sel (Ctrl or Cmd click, or Select more on
// a phone): { kind, th, t } each. Changes apply to all of them at once.
let more = [];
let multiMode = false;
const selection = () => (sel ? [sel, ...more] : []);
function setSelection(refs, quiet = true) {
  sel = refs.length ? { corner: -1, ...refs[0] } : null;
  more = refs.slice(1).map((r) => ({ kind: r.kind, th: r.th, t: r.t }));
  showSelection();
  if (!quiet) announce(refs.length > 1 ? T('sel.many', { n: refs.length }) : refs.length ? T(sel.kind === 'panel' ? 'sel.panel' : 'sel.seed') : T('sel.none'));
}
// Adds an orb to the selection, or takes it out.
function toggleRef(ref) {
  const q = ref.kind === 'panel' ? design.panels[ref.i] : design.seeds[ref.i];
  if (!q) return;
  const r = { kind: ref.kind, th: q.th, t: q.t }, all = selection();
  const at = all.findIndex((x) => x.kind === r.kind && same(x, r));
  setSelection(at >= 0 ? all.filter((_, j) => j !== at) : [...all, r], false);
}
const inSelection = (ref) => {
  const q = ref.kind === 'panel' ? design.panels[ref.i] : design.seeds[ref.i];
  return !!q && selection().some((x) => x.kind === ref.kind && same(x, q));
};
function selIndex() {
  if (!sel) return -1;
  const list = sel.kind === 'panel' ? design.panels : design.seeds;
  return list.findIndex((q) => same(q, sel));
}
function select(next, quiet = false) {
  sel = next ? { corner: -1, ...next } : null;
  more = [];
  showSelection();
  if (!quiet && sel) announce(T(sel.kind === 'panel' ? 'sel.panel' : 'sel.seed'));
}
// What the view shows with no pointer over it: the eraser shows every orb.
const restOverlays = () => (settings.tool === 'erase' ? orbOverlays() : []);
// Every orb: stamped panels as squares, fixed orbs filled, orbs placed by
// filling hollow, and the small orbs that keep to stamped edges.
function orbOverlays() {
  const out = [], i = selIndex();
  const on = (kind, q) => more.some((r) => r.kind === kind && same(r, q));
  design.panels.forEach((P, k) => {
    const B = buildPanel(shape, P);
    // A hole has no glass to show it, so its outline is drawn.
    if (P.hole) out.push({ pts: B.corners, dash: true });
    out.push({ orb: B.c, n: B.n, style: P.hole ? 'hole' : 'stamp', active: (sel?.kind === 'panel' && k === i) || on('panel', P), ref: { kind: 'panel', i: k } });
  });
  design.seeds.forEach((q, k) => {
    const f = shape.frame(q.th, q.t);
    out.push({ orb: add(f.p, mul(f.n, q.depth || 0)), n: f.n, style: q.fixed ? 'fixed' : 'auto', active: (sel?.kind === 'seed' && k === i) || on('seed', q), ref: { kind: 'seed', i: k } });
  });
  for (const e of result?.edgeOrbs || []) out.push({ orb: e.p, n: e.n, style: 'edge', ref: { kind: 'panel', i: e.stamps[0] } });
  return out;
}
// The orb nearest a client position (within reach), as { kind, i }.
function orbAt(x, y) {
  let best = null, bd = 18;
  for (const o of orbOverlays()) {
    if (!o.orb || !view.facing(o.orb, o.n)) continue;
    const [ox, oy] = view.toClient(o.orb);
    const d = Math.hypot(ox - x, oy - y) + (o.style === 'edge' ? 6 : 0);
    if (d < bd) { bd = d; best = o.ref; }
  }
  return best;
}
// What a click on a panel picks: its stamped panel or its orb.
function refOfFace(f) {
  const F = result?.faces[f];
  if (!F) return null;
  if (F.kind >= 0) return { kind: 'panel', i: F.kind };
  if (F.seed >= 0) return { kind: 'seed', i: F.seed };
  if (F.edge >= 0) return { kind: 'panel', i: result.edgeOrbs[F.edge].stamps[0] };
  return null;
}
// A hole has no face to click, so a click on the shape inside one picks it.
function holeAt(x, y) {
  const hit = view.pickClient(x, y);
  if (!hit) return null;
  const k = E.panelAt(design, shape, hit.th, hit.t);
  return k >= 0 && design.panels[k].hole ? { kind: 'panel', i: k } : null;
}
const refAt = (x, y) => orbAt(x, y) || holeAt(x, y) || refOfFace(view.faceAt(x, y));
const selectRef = (ref, quiet) => {
  const q = ref.kind === 'panel' ? design.panels[ref.i] : design.seeds[ref.i];
  if (q) select({ kind: ref.kind, th: q.th, t: q.t }, quiet);
};

// The orbs, the selection's outline with its copies dashed, and the corner handles.
function showSelection() {
  if (settings.tool === 'erase') view.setOverlays(orbOverlays());
  if (settings.tool !== 'select') { ctxBar.hidden = true; return; }
  const i = selIndex();
  if (sel && i < 0) sel = null;
  ctxBar.hidden = !sel;
  const out = [];
  if (sel?.kind === 'panel') {
    const P = design.panels[i];
    const B = buildPanel(shape, P);
    for (const j of E.orbitOf(design, i, settings.sym)) if (j !== i) out.push({ pts: buildPanel(shape, design.panels[j]).corners, dash: true });
    out.push({ pts: B.corners });
    if (sel.corner >= P.poly.length) sel.corner = -1;
    B.corners.forEach((c, k) => out.push({ dot: c, active: k === sel.corner }));
    ctxInfo.textContent = P.hole ? T('ctx.hole', { n: P.poly.length }) : T('ctx.info', { n: P.poly.length, d: fmt(P.depth || 0, 1) });
    ctxPanel[7].disabled = P.poly.length <= 3;
  } else if (sel) {
    const q = design.seeds[i];
    // The orb's own panel, outlined.
    if (result) {
      const V = result.verts;
      for (const f of result.faces) if (f.seed === i) out.push({ pts: f.v.map((k) => [V[k * 3], V[k * 3 + 1], V[k * 3 + 2]]) });
    }
    ctxInfo.textContent = T(q.fixed ? 'ctx.orb' : 'ctx.orbAuto', { d: fmt(q.depth || 0, 1) });
  }
  ctxPanel.forEach((b, k) => { b.hidden = !!sel && sel.kind !== 'panel' && k !== 4 && k !== 5; });
  ctxFreeze.hidden = sel?.kind !== 'seed';
  if (more.length) {
    const all = selection(), panels = all.some((r) => r.kind === 'panel');
    ctxInfo.textContent = T('ctx.many', { n: all.length });
    ctxPanel.forEach((b, k) => { b.hidden = k >= 6 || (!panels && k < 4); });
    ctxFreeze.hidden = !all.some((r) => r.kind === 'seed');
    for (const r of more) {
      const list = r.kind === 'panel' ? design.panels : design.seeds, k = list.findIndex((q) => same(q, r));
      if (k < 0) continue;
      if (r.kind === 'panel') out.push({ pts: buildPanel(shape, list[k]).corners });
      else if (result) { const V = result.verts; for (const f of result.faces) if (f.seed === k) out.push({ pts: f.v.map((v) => [V[v * 3], V[v * 3 + 1], V[v * 3 + 2]]) }); }
    }
  }
  ctxMulti.setAttribute('aria-pressed', String(multiMode));
  view.setOverlays([...out, ...orbOverlays()]);
}

// The panel of a seed as it is now (the largest patch, if split).
function outlineOf(i) {
  if (!result) return null;
  const V = result.verts;
  let best = null, area = 0;
  for (const f of result.faces) {
    if (f.seed !== i) continue;
    const pts = f.v.map((k) => [V[k * 3], V[k * 3 + 1], V[k * 3 + 2]]);
    let a = 0;
    for (let k = 1; k + 1 < pts.length; k++) a += Math.hypot(...cross(sub(pts[k], pts[0]), sub(pts[k + 1], pts[0])));
    if (a > area) { area = a; best = pts; }
  }
  return best;
}
// Every selected orb's panel becomes a stamped panel, as one step.
function freezeAll() {
  const jobs = selection().filter((r) => r.kind === 'seed').map((r) => {
    const k = design.seeds.findIndex((q) => same(q, r));
    return { r, outline: k >= 0 ? outlineOf(k) : null };
  }).filter((j) => j.outline);
  let d = design;
  for (const { r, outline } of jobs) {
    const k = d.seeds.findIndex((q) => same(q, r));
    if (k >= 0) d = E.freezeSeed(d, shape, k, outline, editOpts());
  }
  if (d === design) return;
  commit(d);
  setSelection(selection().filter((r) => r.kind === 'panel'));
  announce(T('frozen'));
}

// The selected orb's panel, as it is now, becomes a stamped panel.
function freezeSel() {
  if (more.length) { freezeAll(); return; }
  const i = selIndex();
  if (i < 0 || sel.kind !== 'seed' || !result) return;
  const V = result.verts;
  let best = null, area = 0;
  for (const f of result.faces) {
    if (f.seed !== i) continue;
    const pts = f.v.map((k) => [V[k * 3], V[k * 3 + 1], V[k * 3 + 2]]);
    let a = 0;
    for (let k = 1; k + 1 < pts.length; k++) a += Math.hypot(...cross(sub(pts[k], pts[0]), sub(pts[k + 1], pts[0])));
    if (a > area) { area = a; best = pts; }
  }
  if (!best) return;
  const q = design.seeds[i];
  const next = E.freezeSeed(design, shape, i, best, editOpts());
  if (next === design) return;
  const filled = next;
  commit(filled);
  const k = E.panelAt(filled, shape, q.th, q.t);
  if (k >= 0) selectRef({ kind: 'panel', i: k }, true);
  announce(T('frozen'));
}

// One change to every selected panel and orb, as one step.
function editAll(op) {
  let d = design;
  const refs = [];
  for (const r of selection()) {
    const list = r.kind === 'panel' ? d.panels : d.seeds, k = list.findIndex((q) => same(q, r));
    // Gone: a copy of one already changed.
    if (k < 0) continue;
    const q = list[k];
    let ch = null;
    if (op.move) { const [th, t] = stepFrom(q.th, q.t, op.move); ch = { th, t }; }
    else if (op.push) ch = { depth: Math.max(-50, Math.min(50, (q.depth || 0) + op.push * (op.fine ? 5 : 1))) };
    else if (r.kind === 'panel' && op.turn) ch = { poly: E.rotatePoly(q.poly, op.turn * (op.fine ? 5 : 15) * deg) };
    else if (r.kind === 'panel' && op.scale) ch = { poly: E.scalePoly(q.poly, op.scale) };
    if (ch) d = r.kind === 'panel' ? E.editPanel(d, shape, k, ch, editOpts()) : E.editSeed(d, k, ch, editOpts());
    refs.push({ kind: r.kind, th: wrapTh(ch?.th ?? q.th), t: clampT(ch?.t ?? q.t) });
  }
  if (d === design) return;
  const moved = op.move || op.turn || op.scale;
  commit(moved && refs.some((r) => r.kind === 'panel') ? withFill(d, [...selection(), ...refs]) : d);
  setSelection(refs);
  announce(T('sel.many', { n: refs.length }));
}

// One change to the selected panel, from a button or key.
function editSel(op) {
  const i = selIndex();
  if (i < 0) return;
  if (more.length) { editAll(op); return; }
  if (sel.kind === 'seed') {
    const q = design.seeds[i];
    let change = null;
    if (op.move) { const [th, t] = stepFrom(q.th, q.t, op.move); change = { th, t }; }
    else if (op.push) change = { depth: (q.depth || 0) + op.push * (op.fine ? 5 : 1) };
    if (!change) return;
    commit(E.editSeed(design, i, change, editOpts()));
    select({ kind: 'seed', th: wrapTh(change.th ?? q.th), t: clampT(change.t ?? q.t) }, true);
    announce(T('sel.orb', { d: fmt(design.seeds[selIndex()]?.depth || 0, 1) }));
    return;
  }
  const P = design.panels[i];
  let change = null;
  let corner = sel.corner;
  if (op.turn) change = { poly: E.rotatePoly(P.poly, op.turn * (op.fine ? 5 : 15) * deg) };
  else if (op.scale) change = { poly: E.scalePoly(P.poly, op.scale) };
  else if (op.push) change = { depth: Math.max(-50, Math.min(50, (P.depth || 0) + op.push * (op.fine ? 5 : 1))) };
  else if (op.addCorner) {
    // A new corner halfway along the edge after the selected corner (or the longest edge).
    let k = corner;
    if (k < 0) {
      let best = -1;
      P.poly.forEach(([ax, ay], j) => { const [bx, by] = P.poly[(j + 1) % P.poly.length]; const l = Math.hypot(bx - ax, by - ay); if (l > best) { best = l; k = j; } });
    }
    const [ax, ay] = P.poly[k], [bx, by] = P.poly[(k + 1) % P.poly.length];
    const poly = P.poly.slice();
    poly.splice(k + 1, 0, [(ax + bx) / 2, (ay + by) / 2]);
    change = { poly };
    corner = k + 1;
  } else if (op.removeCorner) {
    if (P.poly.length <= 3) return;
    const k = corner >= 0 ? corner : P.poly.length - 1;
    change = { poly: P.poly.filter((_, j) => j !== k) };
    corner = -1;
  } else if (op.move) {
    if (corner >= 0) {
      const [u, v] = tangentStep(P.th, P.t, op.move);
      change = { poly: P.poly.map((q, j) => (j === corner ? [q[0] + u, q[1] + v] : q)) };
    } else {
      const [th, t] = stepFrom(P.th, P.t, op.move);
      change = { th, t };
    }
  }
  if (!change) return;
  const next = E.editPanel(design, shape, i, change, editOpts());
  const at = { th: wrapTh(change.th ?? P.th), t: clampT(change.t ?? P.t) };
  // Pushing in or out leaves the layout alone.
  commit(op.push ? next : withFill(next, [P, at]));
  select({ kind: 'panel', ...at, corner }, true);
  announce(T('sel.changed', { n: design.panels[selIndex()]?.poly.length ?? 0, d: fmt(design.panels[selIndex()]?.depth || 0, 1) }));
}
function deleteSel() {
  const i = selIndex();
  if (i < 0) return;
  if (sel.kind === 'panel' && sel.corner >= 0 && !more.length) { editSel({ removeCorner: true }); return; }
  // Every selected panel and orb, each with its symmetric copies.
  const all = selection();
  let next = design;
  for (const r of all) {
    const list = r.kind === 'panel' ? next.panels : next.seeds, k = list.findIndex((q) => same(q, r));
    if (k < 0) continue;
    next = r.kind === 'panel' ? E.removePanel(next, k, settings.sym) : E.removeSeed(next, shape, k, settings.sym, settings.size);
  }
  select(null, true);
  commit(withFill(next, all));
  announce(T('sel.deleted'));
}
const wrapTh = (th) => ((th % TAU) + TAU) % TAU;
const clampT = (t) => Math.min(0.999, Math.max(0.001, t));

// A step of mm millimetres in the tangent plane at (th, t), in the direction
// that moves the right way on screen: [dx, dy] in screen terms.
function tangentStep(th, t, [sx, sy, mm]) {
  const f = shape.frame(th, t);
  const s0 = view.toClient(f.p), s1 = view.toClient(add(f.p, mul(f.e1, 10))), s2 = view.toClient(add(f.p, mul(f.e2, 10)));
  const a = [(s1[0] - s0[0]) / 10, (s1[1] - s0[1]) / 10], b = [(s2[0] - s0[0]) / 10, (s2[1] - s0[1]) / 10];
  const det = a[0] * b[1] - a[1] * b[0];
  let u = sx, v = sy;
  if (Math.abs(det) > 1e-6) { u = (sx * b[1] - sy * b[0]) / det; v = (a[0] * sy - a[1] * sx) / det; }
  const l = Math.hypot(u, v) || 1;
  return [(u / l) * mm, (v / l) * mm];
}
function stepFrom(th, t, move) {
  const [u, v] = tangentStep(th, t, move);
  const f = shape.frame(th, t);
  const gth = dot(shape.dth(th, t), f.e1), gt = dot(shape.dt(th, t), f.e2);
  return [th + u / (gth || 1), t + v / (gt || 1)];
}

// Draw: corners clicked one by one become a panel.
let drawPts = [];
let drawHover = null;
function drawOverlay() {
  const pts = drawPts.map((q) => shape.point(q.th, q.t));
  const out = pts.map((p, k) => ({ dot: p, active: k === 0 && drawPts.length >= 3 }));
  if (pts.length) out.unshift({ pts: drawHover ? [...pts, shape.point(drawHover.th, drawHover.t)] : pts, open: true });
  // The curve it will make, closed.
  if (settings.curve && drawPts.length >= 3) {
    const P = E.drawnPanel(shape, drawPts, true, settings.size * 0.16);
    if (P) out.unshift({ pts: buildPanel(shape, P).corners, dash: true });
  }
  view.setOverlays(out);
  drawFinish.disabled = drawPts.length < 3;
  drawBack.disabled = !drawPts.length;
  drawCancel.disabled = !drawPts.length;
}
function addDrawPoint(hit) {
  if (drawPts.length >= 3) {
    // Back on the first corner closes the outline.
    const [x0, y0] = view.toClient(shape.point(drawPts[0].th, drawPts[0].t)), [x1, y1] = view.toClient(shape.point(hit.th, hit.t));
    if (Math.hypot(x1 - x0, y1 - y0) < 14) { finishDraw(); return; }
  }
  if (drawPts.length >= 24) return;
  drawPts.push(hit);
  announce(T('draw.count', { n: drawPts.length }));
  drawOverlay();
}
function finishDraw() {
  if (drawPts.length < 3) return;
  const P = E.drawnPanel(shape, drawPts, settings.curve, settings.size * 0.16);
  drawPts = [];
  drawHover = null;
  drawOverlay();
  if (!P) { announce(T('draw.tooSmall')); return; }
  if (settings.hole) P.hole = true;
  commit(withFill(E.stamp(design, shape, P, editOpts()), [P]));
  announce(T('draw.done'));
}
function cancelDraw(quiet = false) {
  if (!drawPts.length) return;
  drawPts = [];
  drawHover = null;
  if (settings.tool === 'draw') drawOverlay();
  if (!quiet) announce(T('draw.cancelled'));
}

// Dragging: a selected panel's corner, or any orb (grab it, or anywhere on
// its panel). An orb placed by filling becomes fixed once moved.
let drag = null;
function startDrag(e) {
  const i = selIndex();
  if (sel?.kind === 'panel' && i >= 0) {
    const B = buildPanel(shape, design.panels[i]);
    const k = B.corners.findIndex((c) => { const [x, y] = view.toClient(c); return Math.hypot(x - e.clientX, y - e.clientY) < 16; });
    if (k >= 0) {
      sel.corner = k;
      drag = { type: 'corner', base: design, i, k, x: e.clientX, y: e.clientY, moved: false };
      showSelection();
      return true;
    }
  }
  const ref = refAt(e.clientX, e.clientY);
  if (!ref) return false;
  const q = ref.kind === 'panel' ? design.panels[ref.i] : design.seeds[ref.i];
  if (!q) return false;
  if (e.ctrlKey || e.metaKey || multiMode) { toggleRef(ref); return true; }
  // A member of a selection of several: they all move together.
  if (more.length && inSelection(ref)) {
    const hit = view.pickClient(e.clientX, e.clientY) || q;
    const items = selection().map((r) => ({ kind: r.kind, from: { th: r.th, t: r.t } }));
    drag = { type: 'group', base: design, items, off: { th: angleDiff(hit.th, q.th), t: hit.t - q.t }, from: { th: q.th, t: q.t }, x: e.clientX, y: e.clientY, moved: false };
    return true;
  }
  selectRef(ref);
  // The pointer keeps its offset from the orb, so nothing jumps on the first move.
  const hit = view.pickClient(e.clientX, e.clientY) || q;
  drag = { type: ref.kind, base: design, i: ref.i, off: { th: angleDiff(hit.th, q.th), t: hit.t - q.t }, from: q, x: e.clientX, y: e.clientY, moved: false };
  return true;
}
function moveDrag(e) {
  if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
  drag.moved = true;
  const hit = view.pickClient(e.clientX, e.clientY);
  if (!hit) return;
  const { base, i } = drag;
  if (drag.type === 'group') {
    const at = { th: wrapTh(hit.th - drag.off.th), t: clampT(hit.t - drag.off.t) };
    const dth = angleDiff(at.th, drag.from.th), dt = at.t - drag.from.t;
    let d = base;
    const refs = [];
    for (const it of drag.items) {
      const list = it.kind === 'panel' ? d.panels : d.seeds, k = list.findIndex((q) => same(q, it.from));
      if (k < 0) continue;
      const to = { th: wrapTh(it.from.th + dth), t: clampT(it.from.t + dt) };
      d = it.kind === 'panel' ? E.editPanel(d, shape, k, to, editOpts()) : E.editSeed(d, k, to, editOpts());
      refs.push({ kind: it.kind, ...to });
    }
    design = d;
    drag.refs = refs;
    sel = { corner: -1, ...refs[0] };
    more = refs.slice(1);
  } else if (drag.type === 'corner') {
    const P = base.panels[i], B = buildPanel(shape, P);
    // The corner follows the pointer in the panel's plane.
    const v = sub(shape.point(hit.th, hit.t), B.c);
    const poly = P.poly.map((q, j) => (j === drag.k ? [dot(v, B.e1), dot(v, B.e2)] : q));
    design = E.editPanel(base, shape, i, { poly }, editOpts());
  } else {
    const r = drag.type === 'panel' ? Math.max(...base.panels[i].poly.map(([x, y]) => Math.hypot(x, y))) : settings.size / 2;
    const at = snap({ th: wrapTh(hit.th - drag.off.th), t: clampT(hit.t - drag.off.t) }, r * 2);
    if (drag.type === 'panel') design = E.editPanel(base, shape, i, at, editOpts());
    else design = E.editSeed(base, i, at, editOpts());
    sel.th = at.th;
    sel.t = at.t;
    drag.to = at;
  }
  showSelection();
  requestCompute();
}
function endDrag() {
  const d = drag;
  drag = null;
  if (!d.moved) return;
  // Orbs stay exactly where they're put; a stamped panel that moved makes
  // room by moving the filled orbs near it, once.
  const next = d.type === 'seed' ? design
    : d.type === 'group' ? (d.items.some((it) => it.kind === 'panel') ? withFill(design, [...d.items.map((it) => it.from), ...d.refs]) : design)
      : withFill(design, [d.from || d.base.panels[d.i], d.to || sel]);
  design = d.base;
  commit(next, d.base);
}
function cancelDrag() {
  if (!drag) return;
  design = drag.base;
  if (drag.type === 'group') setSelection(drag.items.map((it) => ({ kind: it.kind, ...it.from })));
  else if (drag.from) { sel.th = drag.from.th; sel.t = drag.from.t; }
  drag = null;
  showSelection();
  requestCompute();
}

const pointers = new Map();
let orbit = null;
canvas.addEventListener('pointerdown', (e) => {
  canvas.focus({ preventScroll: true });
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size >= 2) {
    cancelStroke();
    cancelDrag();
    const [a, b] = [...pointers.values()];
    orbit = { pinch: true, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
    return;
  }
  if (e.button === 1 || e.button === 2 || e.shiftKey) {
    orbit = { x: e.clientX, y: e.clientY, moved: 0 };
    return;
  }
  if (e.button !== 0) return;
  const hit = view.pickClient(e.clientX, e.clientY);
  if (settings.tool === 'select') {
    if (!startDrag(e)) { select(null, true); orbit = { x: e.clientX, y: e.clientY, moved: 0, clear: true }; }
    return;
  }
  if (settings.tool === 'draw') {
    if (hit) orbit = { x: e.clientX, y: e.clientY, moved: 0, draw: hit };
    else orbit = { x: e.clientX, y: e.clientY, moved: 0 };
    return;
  }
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
    if (settings.tool === 'select') showSelection();
  } else if (drag) {
    moveDrag(e);
  } else if (stroke) {
    const hit = view.pickClient(e.clientX, e.clientY);
    if (hit) extendStroke(hit);
  } else if (e.pointerType !== 'touch') {
    if (settings.tool === 'draw') {
      drawHover = view.pickClient(e.clientX, e.clientY);
      if (drawPts.length) drawOverlay();
    } else if (settings.tool !== 'select') view.setOverlays(previewAt(view.pickClient(e.clientX, e.clientY)));
  }
});
const pointerEnd = (e) => {
  pointers.delete(e.pointerId);
  if (stroke) endStroke();
  if (drag) {
    const moved = drag.moved;
    endDrag();
    if (!moved) selectFace(view.faceAt(e.clientX, e.clientY), true);
  }
  if (orbit && !orbit.pinch && orbit.moved < 4) {
    if (orbit.draw) addDrawPoint(orbit.draw);
    else if (orbit.clear) selectFace(view.faceAt(e.clientX, e.clientY));
  }
  if (!pointers.size) orbit = null;
};
canvas.addEventListener('pointerup', pointerEnd);
canvas.addEventListener('pointercancel', (e) => { cancelStroke(); cancelDrag(); pointerEnd(e); });
canvas.addEventListener('pointerleave', (e) => {
  if (e.pointerType === 'touch' || stroke || drag) return;
  if (settings.tool === 'draw') { drawHover = null; drawOverlay(); } else if (settings.tool !== 'select') view.setOverlays(restOverlays());
});
canvas.addEventListener('dblclick', () => { if (settings.tool === 'draw') finishDraw(); });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('wheel', (e) => { e.preventDefault(); view.zoom(Math.exp(e.deltaY * 0.0015)); }, { passive: false });

const centreOverlay = () => {
  if (settings.tool === 'select') showSelection();
  else if (settings.tool === 'draw') { drawHover = view.pickCentre(); drawOverlay(); } else view.setOverlays(previewAt(view.pickCentre()));
};
canvas.addEventListener('focus', () => { if (!pointers.size) { view.setFocusMark(true); centreOverlay(); } });
canvas.addEventListener('blur', () => { view.setFocusMark(false); if (settings.tool !== 'select' && settings.tool !== 'draw') view.setOverlays(restOverlays()); });

// Enter and Space use the tool at the centre mark of the view.
function useAtCentre(key, add = false) {
  const hit = view.pickCentre();
  const [cx, cy] = view.centreClient();
  if (settings.tool === 'select') {
    const ref = refAt(cx, cy);
    if (ref && (add || multiMode)) toggleRef(ref);
    else if (ref) selectRef(ref);
    selectFace(view.faceAt(cx, cy), true);
    return;
  }
  if (settings.tool === 'draw') {
    if (key === 'Enter' && drawPts.length >= 3) finishDraw();
    else if (hit) addDrawPoint(hit);
    return;
  }
  if (hit) { startStroke(hit); endStroke(); }
}

// Every shortcut, wherever the focus is (except in a field or a dialog).
document.addEventListener('keydown', (e) => {
  if (e.altKey || e.defaultPrevented) return;
  if (e.target.closest?.('input, select, textarea, dialog')) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (e.ctrlKey || e.metaKey) {
    if (k === 'z' && !e.shiftKey) undo();
    else if ((k === 'z' && e.shiftKey) || k === 'y') redo();
    else if ((e.key === 'Enter' || e.key === ' ') && e.target === canvas) useAtCentre(e.key, true);
    else return;
    e.preventDefault();
    return;
  }
  const onCanvas = e.target === canvas;
  // Focus on a control: Enter, Space and arrows belong to it.
  const onButton = !!e.target.matches?.('button, a, [tabindex]:not(canvas):not(main)');
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const step = e.shiftKey ? 10 : 2;
  const selected = settings.tool === 'select' && selIndex() >= 0;
  if (arrows[e.key] && selected && !onButton) {
    editSel({ move: [...arrows[e.key], step] });
  } else if (arrows[e.key] && onCanvas) {
    const [x, y] = arrows[e.key];
    view.orbit(x * 0.15, y * 0.12);
    centreOverlay();
  } else if ((e.key === 'Enter' || e.key === ' ') && onCanvas) {
    useAtCentre(e.key, e.ctrlKey || e.metaKey);
  } else if (e.key === 'Escape') {
    if (settings.tool === 'draw' && drawPts.length) cancelDraw();
    else if (sel?.corner >= 0) { sel.corner = -1; showSelection(); } else if (sel) { select(null, true); announce(T('sel.none')); } else return;
  } else if ((e.key === 'Delete' || e.key === 'Backspace') && !onButton) {
    if (settings.tool === 'draw' && drawPts.length) { drawPts.pop(); drawOverlay(); } else if (selected) deleteSel(); else return;
  } else if ((e.key === 'PageUp' || e.key === 'PageDown') && selected && !onButton) {
    editSel({ push: e.key === 'PageUp' ? 1 : -1, fine: e.shiftKey });
  } else if (onButton && (e.key === 'Enter' || e.key === ' ')) {
    return;
  } else if (TOOLS.some((n) => TOOL_KEYS[n] === k) && !e.shiftKey) {
    setTool(TOOLS.find((n) => TOOL_KEYS[n] === k));
    announce(T('toolNow', { tool: T(`tool.${settings.tool}`) }));
  } else if (k === 'h' && !e.shiftKey) {
    setHole(!settings.hole);
  } else if (k === 'k' && selected && sel.kind === 'seed') {
    freezeSel();
  } else if (k === 'f' && !e.shiftKey) {
    fillAll();
  } else if (/^[3-9]$/.test(k)) {
    settings.stamp.sides = +k;
    if (settings.tool !== 'stamp') setTool('stamp');
    refreshFields();
    save();
    announce(T('sidesNow', { n: k }));
    centreOverlay();
  } else if ((k === '[' || k === ']') && settings.tool === 'sculpt') {
    settings.sculpt.radius = Math.min(400, Math.max(10, settings.sculpt.radius + (k === ']' ? 10 : -10)));
    refreshFields(); save();
    announce(T('sculpt.radiusNow', { v: settings.sculpt.radius }));
    centreOverlay();
  } else if (k === 'x' && settings.tool === 'sculpt') {
    settings.sculpt.mode = SCULPT_MODES[(SCULPT_MODES.indexOf(settings.sculpt.mode) + 1) % SCULPT_MODES.length];
    refreshFields(); save();
    announce(T(`sculpt.${settings.sculpt.mode}`));
  } else if (k === '[' || k === ']') {
    if (selected && sel.kind === 'panel') editSel({ scale: k === ']' ? 1.1 : 1 / 1.1 });
    else {
      settings.stamp.width = Math.min(400, Math.max(8, settings.stamp.width + (k === ']' ? 5 : -5)));
      refreshFields();
      save();
      announce(T('widthNow', { v: settings.stamp.width }));
      centreOverlay();
    }
  } else if (k === 'r') {
    if (selected && sel.kind === 'panel') editSel({ turn: e.shiftKey ? -1 : 1 });
    else {
      settings.stamp.turn = ((settings.stamp.turn + (e.shiftKey ? -15 : 15) + 540) % 360) - 180;
      refreshFields();
      save();
      announce(T('turnNow', { v: settings.stamp.turn }));
      centreOverlay();
    }
  } else if (k === 'c' && selected && sel.kind === 'panel') {
    const n = design.panels[selIndex()].poly.length;
    sel.corner = ((sel.corner < 0 ? (e.shiftKey ? 0 : -1) : sel.corner) + (e.shiftKey ? -1 : 1) + n) % n;
    showSelection();
    announce(T('sel.corner', { i: sel.corner + 1, n }));
  } else if (k === 'n' && selected && sel.kind === 'panel') {
    editSel({ addCorner: true });
  } else if (k === '+' || k === '=') {
    view.zoom(0.85);
  } else if (k === '-' || k === '_') {
    view.zoom(1 / 0.85);
  } else if (k === 'g') {
    settings.solid = !settings.solid;
    refreshFields(); save(); showMesh();
  } else if (k === 'l') {
    settings.labels = !settings.labels;
    refreshFields(); save(); showLabels();
  } else if (k === 'm') {
    settings.sym.mirror = !settings.sym.mirror;
    refreshFields(); save(); requestCompute();
    announce(T(settings.sym.mirror ? 'mirrorOn' : 'mirrorOff'));
  } else if (k === '?' || (k === '/' && e.shiftKey)) {
    keysDialog.showModal();
  } else return;
  e.preventDefault();
});

// Start ------------------------------------------------------------------

setTool(settings.tool);
setShape();
refreshFields();
requestCompute();
