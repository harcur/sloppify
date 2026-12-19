// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

import { initPage, guardStore } from '../../shared/page.js';
import { extendStrings, t } from '../../shared/i18n.js';
import { h } from '../../shared/dom.js';
import { openStore } from '../../shared/storage.js';
import { confirmDialog } from '../../shared/dialog.js';
import { optionsSheet } from '../../shared/sheet.js';
import { icon } from '../../shared/icons.js';
import { sourceUrl } from '../../shared/config.js';
import { strings } from './strings.js';
import { PRESETS, buildShape, cleanProfile, regularPolygon, TAU, wrap, dot, sub, add, mul, dist } from './shape.js';
import * as E from './edit.js';
import * as N from './net.js';
import { createView } from './view.js';
import { createProfileEditor } from './profile.js';
import { sheetSVG, piecesSVG, buildPattern } from './pattern.js';
import { encodeHandoff } from '../../shared/handoff.js';
import { computeMesh, drift } from './compute.js';
import { layoutNet, netFromDesign } from './convert.js';
import { buildJig, segmentsOf, stl, JIG_DEFAULTS } from './jig.js';
import { PALETTE, isColour, setTint, carryTints, cleanTints, compactTints } from './tint.js';
import { toFile, fromFile, fileName } from './file.js';

extendStrings(strings);

const TOOL_ID = 'lamp-panels';
const name = t(`${TOOL_ID}.name`);
const T = (k, v) => t(`${TOOL_ID}.${k}`, v);
const SOURCE_PATH = 'tools/lamp-panels/';
const { main } = initPage({ toolId: TOOL_ID, toolName: name, license: 'MIT', sourcePath: SOURCE_PATH, app: true });

// Saved: the design (shape and lead lines) and the settings.
const store = openStore(TOOL_ID, { version: 1 });
const saving = await guardStore(store, name);

// Settings ------------------------------------------------------------

const TOOLS = ['select', 'draw', 'cut', 'stamp', 'fill', 'paint', 'sculpt', 'erase'];
const COLOURS = PALETTE.map(([id]) => id);
// The piece holder whole, or a slice of it: 1/2, 1/3, ... of a turn.
const SCULPT_MODES = ['raise', 'lower', 'smooth'];
const DEFAULTS = {
  tool: 'select', size: 45, labels: false, solid: true, ghost: true, magnet: true,
  sym: { n: 6, mirror: true },
  stamp: { sides: 6, width: 60, turn: 0, follow: true },
  hole: false,
  sculpt: { mode: 'raise', radius: 60, strength: 4 },
  erase: { radius: 10 },
  paint: { colour: 'amber' },
  render: { on: true, tape: 5.6 },
  open: {},
  jig: { ...JIG_DEFAULTS, span: 0, show: false },
  fill: { by: 'count', count: 6 },
  glass: { thickness: 3, gap: 1, ref: 'inner', round: 4, fit: 1.5 },
};
// Copper foil as it's sold, by width (mm, and the inch size on the reel).
// It wraps round the edge of the glass: what's left after the glass's
// thickness shows on the two faces, half on each.
const TAPES = [[4, '5/32'], [4.8, '3/16'], [5.6, '7/32'], [6.4, '1/4'], [9.5, '3/8']];
// A foil width from the settings; older settings kept how far the foil
// came onto the face (foil, mm), turned into the nearest width.
function tapeOf(rs, g) {
  if (TAPES.some(([w]) => w === rs.tape)) return rs.tape;
  if (typeof rs.foil === 'number' && Number.isFinite(rs.foil)) {
    const want = 2 * rs.foil + (typeof g.thickness === 'number' ? g.thickness : 3);
    return TAPES.reduce((a, [w]) => (Math.abs(w - want) < Math.abs(a - want) ? w : a), TAPES[0][0]);
  }
  return 5.6;
}
const foilOver = () => Math.max(0, (settings.render.tape - settings.glass.thickness) / 2);
const num = (v, lo, hi, d) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
function cleanSettings(s) {
  const o = s && typeof s === 'object' ? s : {};
  const st = o.stamp || {}, g = o.glass || {}, sy = o.sym || {}, sc = o.sculpt || {};
  return {
    tool: TOOLS.includes(o.tool) ? o.tool : DEFAULTS.tool,
    size: num(o.size, 10, 300, DEFAULTS.size),
    labels: o.labels === true,
    solid: typeof o.solid === 'boolean' ? o.solid : DEFAULTS.solid,
    ghost: typeof o.ghost === 'boolean' ? o.ghost : DEFAULTS.ghost,
    magnet: typeof o.magnet === 'boolean' ? o.magnet : DEFAULTS.magnet,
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
    erase: { radius: num((o.erase || {}).radius, 2, 100, DEFAULTS.erase.radius) },
    paint: { colour: isColour((o.paint || {}).colour) ? o.paint.colour : DEFAULTS.paint.colour },
    render: {
      on: typeof (o.render || {}).on === 'boolean' ? o.render.on : DEFAULTS.render.on,
      tape: tapeOf(o.render || {}, g),
    },
    // Which sections of the settings are open.
    open: Object.fromEntries(Object.entries(o.open && typeof o.open === 'object' ? o.open : {}).filter(([k, v]) => /^[a-z]{1,20}$/.test(k) && typeof v === 'boolean')),
    jig: {
      width: num((o.jig || {}).width, 2, 30, DEFAULTS.jig.width),
      wall: num((o.jig || {}).wall, 0.8, 10, DEFAULTS.jig.wall),
      depth: num((o.jig || {}).depth, 2, 60, DEFAULTS.jig.depth),
      clear: num((o.jig || {}).clear, 0, 40, DEFAULTS.jig.clear),
      gap: num((o.jig || {}).gap, 0, 20, DEFAULTS.jig.gap),
      ridge: typeof (o.jig || {}).ridge === 'boolean' ? o.jig.ridge : DEFAULTS.jig.ridge,
      span: Math.round(num((o.jig || {}).span, 0, 24, DEFAULTS.jig.span)),
      show: (o.jig || {}).show === true,
    },
    fill: {
      by: ['count', 'size', 'flat'].includes((o.fill || {}).by) ? o.fill.by : DEFAULTS.fill.by,
      count: Math.round(num((o.fill || {}).count, 2, 40, DEFAULTS.fill.count)),
    },
    hole: o.hole === true,
    glass: {
      thickness: num(g.thickness, 0, 20, DEFAULTS.glass.thickness),
      gap: num(g.gap, 0, 10, DEFAULTS.glass.gap),
      // The shape is always the inside of the glass (the outside face
      // follows it, however thick the glass).
      ref: 'inner',
      round: num(g.round, 0, 20, DEFAULTS.glass.round),
      fit: num(g.fit, 0, 5, DEFAULTS.glass.fit),
    },
  };
}
let settings = cleanSettings(saving ? store.get('settings') : null);
const editOpts = () => ({ sym: settings.sym, size: settings.size });

function freshDesign(profile = PRESETS.dome, kind = 'rows') {
  const shapeDef = cleanProfile(profile);
  return { shape: shapeDef, net: layoutNet(buildShape(shapeDef), shapeDef, kind, editOpts()), tints: [] };
}
// A saved design: lead lines, or (saved before there were lead lines)
// stamped panels and orbs, turned into lines once.
function loadDesign(src) {
  if (!src || typeof src !== 'object') return null;
  const shapeDef = cleanProfile(src.shape);
  const net = N.cleanNet(src.net);
  // Lines cut off from the rest (left by an older version) are joined up.
  // Curves drawn before they were kept as curves get their points marked.
  // Slivers along mirror lines (a line and its copy just apart) close up.
  if (net) { const sh = buildShape(shapeDef), sym = editOpts().sym; return { shape: shapeDef, net: N.markCurves(N.mendMirrorSlivers(N.mend(net, sh, sym), sh, sym), sh), tints: cleanTints(src.tints) }; }
  if (!Array.isArray(src.panels) && !Array.isArray(src.seeds)) return null;
  try {
    const old = E.cleanDesign(src, shapeDef);
    if (!old.panels.length && !old.seeds.length) return null;
    return { shape: shapeDef, net: netFromDesign(old, buildShape(shapeDef), editOpts()), tints: [] };
  } catch {
    return null;
  }
}

let design = saving ? loadDesign(store.get('design')) : null;
if (!design) design = freshDesign();
let shape = buildShape(design.shape);
const past = [], future = [];
let result = null, selected = -1;

let saveTimer = 0;
function writeNow() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (!saving) return;
  store.set('design', { shape: design.shape, net: N.compactNet(design.net), tints: compactTints(design.tints) });
  store.set('settings', settings);
}
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeNow, 300);
}
// Leaving the page (or reloading) right after a change still keeps it.
addEventListener('pagehide', () => { if (saveTimer) writeNow(); });

// Elements ------------------------------------------------------------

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
// The glass colours, as a grid of swatches (radio buttons), each named.
function swatchField() {
  const name = uid('sw');
  const inputs = PALETTE.map(([id, hex]) => {
    const oid = uid('o');
    const input = h('input', { type: 'radio', name, id: oid, value: id, class: 'lp-seg-input' });
    input.addEventListener('change', () => { if (input.checked) setColour(id); });
    const chip = h('span', { class: 'lp-chip', 'aria-hidden': 'true' });
    chip.style.setProperty('--chip', hex);
    return [input, h('label', { for: oid, class: 'lp-swatch', title: colourName(id) }, chip, h('span', { class: 'lp-swatch-name' }, colourName(id)))];
  });
  // Any other colour, from the browser's colour picker.
  const pid = uid('c'), pick = h('input', { type: 'color', id: pid, class: 'lp-pick' });
  pick.addEventListener('input', () => { settings.paint.colour = pick.value; save(); inputs.forEach(([i]) => { i.checked = false; }); });
  pick.addEventListener('change', () => setColour(pick.value));
  const own = h('div', { class: 'lp-pick-row' }, h('label', { for: pid }, T('colourPick')), pick);
  const el = h('fieldset', { class: 'lp-seg lp-swatches' }, h('legend', {}, T('colour')), h('div', { class: 'lp-swatch-grid' }, inputs.flat()), own);
  el.refresh = () => {
    inputs.forEach(([i]) => { i.checked = i.value === settings.paint.colour; });
    if (settings.paint.colour.startsWith('#')) pick.value = settings.paint.colour;
  };
  el.refresh();
  return el;
}
// A colour's name: the palette's, or its code for one picked.
function colourName(id) { return id.startsWith('#') ? T('colourOwn', { hex: id }) : T(`colour.${id}`); }
const btn = (label, onclick, cls = 'btn') => h('button', { type: 'button', class: cls, onclick }, label);
const fieldset = (legend, ...kids) => h('fieldset', { class: 'lp-group' }, h('legend', {}, legend), ...kids);


// Icons: stroke drawings on a 24px grid, static markup only.
const ICONS = {
  select: '<path d="M6 3l13 7-6 2-2.5 6z"/>',
  stamp: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/>',
  sculpt: '<path d="M3 17c3 0 4.5-7 9-7s6 7 9 7"/><path d="M3 21h18M12 3v4M9.5 5.5L12 3l2.5 2.5"/>',
  draw: '<path d="M4 19L9 6l6 8 5-9"/><path d="M4 19h.01M9 6h.01M15 14h.01M20 5h.01" stroke-width="4" stroke-linecap="round"/>',
  erase: '<path d="M9 20h11M4 15l8-9 7 6-7 8H8z"/>',
  paint: '<path d="M5 11l7-7 7 7-7 7z"/><path d="M5 11h14"/><path d="M20 15c0 0 2 2.6 2 3.8a2 2 0 0 1-4 0c0-1.2 2-3.8 2-3.8z"/>',
  fill: '<path d="M3 3h18v18H3z"/><path d="M3 12h9l4-9M12 12l4 9M12 12l9-2" stroke-dasharray="2 2"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  undo: '<path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3"/>',
  redo: '<path d="M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3" stroke-linecap="round"/>',
  out: '<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>',
  in: '<path d="M12 4v12M7 11l5 5 5-5M4 20h16"/>',
  split: '<path d="M3 16l9-8 9 8"/><path d="M12 8h.01" stroke-width="5" stroke-linecap="round"/>',
  straight: '<path d="M3 18L21 6"/><path d="M3 18h.01M21 6h.01" stroke-width="4" stroke-linecap="round"/>',
  curve: '<path d="M3 18C6 6 18 6 21 18"/><path d="M3 18h.01M21 18h.01" stroke-width="4" stroke-linecap="round"/>',
  relax: '<path d="M3 12h4l3-6 4 12 3-6h4"/>',
  hole: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" stroke-dasharray="3 2.5"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  done: '<path d="M5 12l5 5 9-10"/>',
  multi: '<path d="M3 3h8v8H3zM13 13h8v8h-8z"/><path d="M17 3v6M14 6h6"/>',
  cut: '<path d="M4 20L20 4"/><path d="M14 4l6 0 0 6" stroke-dasharray="2 2"/><path d="M3 9l6-6M15 21l6-6"/>',
  merge: '<path d="M3 5h8v14H3zM13 5h8v14h-8z" stroke-dasharray="3 2"/><path d="M8 12h8M13 9l3 3-3 3"/>',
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
// A button of the selection's toolbar: icon over a one-word caption, the
// full name and key on hover.
const ctxBtn = (n, cap, label, keys, onclick) => h('button', {
  type: 'button', class: 'lp-ctx-btn', 'aria-label': label, title: label, 'aria-keyshortcuts': keys, onclick,
}, ico(n), h('span', { class: 'lp-ctx-cap', 'aria-hidden': 'true' }, cap));

// View and tools
const canvas = h('canvas', {
  class: 'lp-canvas', tabindex: '0', role: 'application',
  'aria-label': T('view'), 'aria-describedby': 'lp-view-help',
});
const view = createView(canvas);
view.setGhost(settings.ghost);
const viewHelp = h('p', { class: 'lp-help lp-view-help', id: 'lp-view-help' }, T('viewHelp'));
const status = h('p', { class: 'lp-state', role: 'status' }, name);
const TOOL_KEYS = { select: 'v', draw: 'd', cut: 'k', stamp: 's', fill: 'f', paint: 'p', sculpt: 'b', erase: 'e' };
const toolBtns = TOOLS.map((k) => toolBtn(k, T(`cap.${k}`), T(`tool.${k}`), TOOL_KEYS[k], {
  'data-tool': k, 'aria-pressed': String(settings.tool === k), onclick: () => toolClick(k),
}));
const undoBtn = toolBtn('undo', T('cap.undo'), T('undoTitle'), 'Control+Z', { onclick: () => undo() });
const redoBtn = toolBtn('redo', T('cap.redo'), T('redoTitle'), 'Control+Y', { onclick: () => redo() });
const moreBtn = toolBtn('more', T('cap.more'), T('moreTitle'), '', { class: 'lp-tool lp-mob', 'aria-haspopup': 'dialog', onclick: () => optSheet.open() });
const toolbar = h('div', { class: 'lp-tools', role: 'toolbar', 'aria-label': T('tools') }, toolBtns, undoBtn, redoBtn, moreBtn);
const optSheet = optionsSheet({ title: T('options'), sourcePath: SOURCE_PATH, returnFocus: moreBtn });
document.body.append(optSheet.sheet);

// The selection's own toolbar, over the view. Each button says which
// kinds of selection it works on.
const ctxInfo = h('span', { class: 'lp-ctx-info' });
const CTX = [
  ['merge', 'merge', ['piece', 'node'], () => mergeSel(), 'J'],
  ['split', 'split', ['line'], () => splitSel(), 'N'],
  ['curve', 'curve', ['line'], () => curveSel(1), 'U'],
  ['straight', 'straight', ['line'], () => straightenSel(), 'Shift+L'],
  ['hole', 'hole', ['piece'], () => holeSel(), 'H'],
  ['paint', 'paint', ['piece'], () => paintSel(), ''],
  ['fill', 'fill', ['piece'], () => fillSel(), ''],
  ['relax', 'relax', ['node', 'line', 'piece'], () => relaxSel(), 'R'],
  ['in', 'in', ['node', 'line', 'piece'], () => pushSel(-1), 'PageDown'],
  ['out', 'out', ['node', 'line', 'piece'], () => pushSel(1), 'PageUp'],
].map(([k, n, kinds, fn, keys]) => { const b = ctxBtn(n, T(`ctxcap.${k}`), T(`ctx.${k}`), keys, fn); b.kinds = kinds; b.key = k; return b; });
const ctxMulti = ctxBtn('multi', T('ctxcap.multi'), T('ctx.multi'), 'Control+Click', () => { multiMode = !multiMode; showSelection(); announce(T(multiMode ? 'multiOn' : 'multiOff')); });
const ctxBar = h('div', { class: 'lp-ctx', role: 'toolbar', 'aria-label': T('ctx.label'), hidden: true },
  ctxInfo, CTX, ctxMulti,
  ctxBtn('trash', T('ctxcap.delete'), T('ctx.delete'), 'Delete', () => deleteSel()),
  ctxBtn('done', T('ctxcap.done'), T('ctx.done'), 'Escape', () => { multiMode = false; select([]); canvas.focus(); }));

// What the current tool does, and its settings.
const fields = [];
const keep = (el) => { fields.push(el); return el; };
// Fill by a number of pieces, or by a piece size: only the one in use shows.
const fillCountField = keep(sliderField(T('fill.count'), () => settings.fill.count, (v) => { settings.fill.count = v; save(); }, { min: 2, max: 40 }));
const fillSizeField = keep(sliderField(T('size'), () => settings.size, (v) => { settings.size = v; save(); }, { min: 10, max: 300, step: 5 }));
for (const [f, by] of [[fillCountField, 'count'], [fillSizeField, 'size']]) {
  const r = f.refresh;
  f.refresh = () => { r(); f.hidden = settings.fill.by !== by; };
  f.refresh();
}
const drawFinish = btn(T('draw.finish'), () => finishDraw(), 'btn btn-primary');
const drawBack = btn(T('draw.back'), () => drawBackStep());
const drawCancel = btn(T('draw.cancel'), () => cancelDraw());
// The same three as a bar over the view while a line is being drawn.
const penFinish = ctxBtn('done', T('ctxcap.finish'), T('draw.finish'), 'Enter', () => finishDraw());
const penBack = ctxBtn('undo', T('ctxcap.back'), T('draw.back'), 'Backspace', () => drawBackStep());
const penCancel = ctxBtn('trash', T('ctxcap.cancel'), T('draw.cancel'), 'Escape', () => cancelDraw());
const penBar = h('div', { class: 'lp-pen', role: 'toolbar', 'aria-label': T('draw.bar'), hidden: true },
  h('span', { class: 'lp-pen-info' }, T('draw.barInfo')), penFinish, penBack, penCancel);
// What a tool does: folded away under its settings, open where it has none.
const toolHelp = (k) => h('details', { class: 'lp-tool-help' }, h('summary', {}, T('howItWorks')), h('p', { class: 'lp-help' }, T(`help.${k}`)));
// The magnet (Q): points snap to nodes, lines, mirror lines and guides.
const magnetField = () => keep(checkField(T('magnet'), () => settings.magnet, (v) => { settings.magnet = v; save(); refreshFields(); }));
const makesField = () => keep(segField(T('makes'), [[false, T('makes.glass')], [true, T('makes.hole')]], () => settings.hole, (v) => setHole(v)));
const toolOpts = {
  select: h('div', {}, toolHelp('select')),
  cut: h('div', {}, toolHelp('cut'), magnetField()),
  draw: h('div', {}, toolHelp('draw'),
    makesField(),
    magnetField(),
    h('div', { class: 'lp-buttons' }, drawFinish, drawBack, drawCancel)),
  stamp: h('div', {},
    toolHelp('stamp'),
    makesField(),
    keep(segField(T('sides'), Array.from({ length: 10 }, (_, i) => [i + 3, String(i + 3)]), () => settings.stamp.sides, (v) => { settings.stamp.sides = v; save(); centreOverlay(); })),
    keep(sliderField(T('width'), () => settings.stamp.width, (v) => { settings.stamp.width = v; save(); }, { min: 8, max: 400 })),
    keep(sliderField(T('turnBy'), () => settings.stamp.turn, (v) => { settings.stamp.turn = v; save(); }, { min: -180, max: 180, step: 5 })),
    keep(checkField(T('follow'), () => settings.stamp.follow, (v) => { settings.stamp.follow = v; save(); }))),
  fill: h('div', {}, toolHelp('fill'),
    keep(segField(T('fill.by'), [['count', T('fill.byCount')], ['size', T('fill.bySize')], ['flat', T('fill.byFlat')]], () => settings.fill.by, (v) => { settings.fill.by = v; save(); refreshFields(); fillPreviewKey = ''; })),
    fillCountField,
    fillSizeField),
  sculpt: h('div', {},
    toolHelp('sculpt'),
    keep(segField(T('sculpt.mode'), SCULPT_MODES.map((k) => [k, T(`sculpt.${k}`)]), () => settings.sculpt.mode, (v) => { settings.sculpt.mode = v; save(); })),
    keep(sliderField(T('sculpt.radius'), () => settings.sculpt.radius, (v) => { settings.sculpt.radius = v; save(); }, { min: 10, max: 400, step: 5 })),
    keep(sliderField(T('sculpt.strength'), () => settings.sculpt.strength, (v) => { settings.sculpt.strength = v; save(); }, { min: 0.2, max: 20, step: 0.2 })),
    h('div', { class: 'lp-buttons' }, btn(T('sculpt.flatten'), () => flattenSculpt()))),
  paint: h('div', {}, toolHelp('paint'), keep(swatchField())),
  erase: h('div', {},
    toolHelp('erase'),
    keep(sliderField(T('eraseSize'), () => settings.erase.radius, (v) => { settings.erase.radius = v; save(); }, { min: 2, max: 100, step: 1 }))),
};
const toolTitle = h('h2', { class: 'lp-h2 lp-tool-title' });
const toolPanel = h('section', { class: 'lp-tool-opts', 'aria-labelledby': 'lp-tool-title' }, toolTitle, Object.values(toolOpts));
toolTitle.id = 'lp-tool-title';

function setTool(k) {
  if (popTool && popTool !== k) closePop();
  if (k !== 'draw') cancelDraw(true);
  if (k !== 'cut') cutStart = null;
  if (k !== 'select') select([], true);
  settings.tool = k;
  toolBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === k)));
  for (const [n, el] of Object.entries(toolOpts)) el.hidden = n !== k;
  toolTitle.textContent = T(`tool.${k}`);
  canvas.dataset.tool = k;
  showBare();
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
  const plain = !el.querySelector('input, button');
  pop.classList.toggle('lp-pop-plain', plain);
  if (plain) el.querySelector('details').open = true;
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

// Pieces to check, beside the lamp as it's edited (not the finished-lamp
// render), so the piece picked shows selected.
const checks = h('ul', { class: 'lp-checks' });
// Back to a plain dome with even pieces (Undo brings the lamp back): on the
// Panels and the Shape panels.
async function startOver() {
  if (!(await confirmDialog({ title: T('startOverTitle'), body: T('startOverBody'), confirmLabel: T('startOver') }))) return;
  select([], true);
  commit(freshDesign());
  setName('');
  currentId = null;
  if (saving) store.remove('current');
  renderLocal();
  announce(T('startedOver'));
}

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
// A section of the settings that opens and closes (remembered), with its
// heading as the button; and "How it works", folded away, for the longer
// explanations.
function section(id, title, open, ...kids) {
  const el = h('details', { class: 'lp-sec' }, h('summary', { class: 'lp-sec-head' }, h('h2', { class: 'lp-sec-title' }, title)), h('div', { class: 'lp-sec-body' }, ...kids));
  el.open = settings.open[id] ?? open;
  el.dataset.section = id;
  el.addEventListener('toggle', () => { settings.open[id] = el.open; save(); });
  return el;
}
const about = (...keys) => h('details', { class: 'lp-tool-help' }, h('summary', {}, T('howItWorks')), keys.map((k) => h('p', { class: 'lp-help' }, T(k))));
// The Lamp tab: the shape, the pieces on it and how they repeat.
const lampTab = h('div', {},
  section('check', T('check'), true, h('p', { class: 'lp-help' }, T('checkHelp')), checks),
  section('shape', T('tab.shape'), true,
    h('div', { class: 'lp-buttons', role: 'group', 'aria-label': T('presets') },
      h('span', { class: 'lp-buttons-label', 'aria-hidden': 'true' }, T('presets')),
      Object.keys(PRESETS).map((k) => btn(T(`preset.${k}`), () => commit({ ...design, shape: cleanProfile(structuredClone(PRESETS[k])) })))),
    h('figure', { class: 'lp-profile-wrap' }, profileEditor.el),
    h('div', { class: 'lp-buttons' },
      btn(T('addPoint'), () => profileEditor.add()),
      btn(T('removePoint'), () => profileEditor.remove()),
      btn(T('sculpt.flatten'), () => flattenSculpt())),
    h('div', { class: 'lp-row' },
      (shapeFields[0] = numberField(T('height'), () => extent().h, (v) => scaleProfile(1, v / Math.max(1, extent().h)), { min: 20, max: 2000 })),
      (shapeFields[1] = numberField(T('diameter'), () => extent().d, (v) => scaleProfile(v / Math.max(1, extent().d), 1), { min: 30, max: 2000 }))),
    h('div', { class: 'lp-row' },
      (shapeFields[2] = numberField(T('lobes'), () => design.shape.lobes, (v) => commit({ ...design, shape: cleanProfile({ ...design.shape, lobes: Math.round(v), depth: design.shape.depth || (v ? 0.06 : 0) }) }), { min: 0, max: 24 })),
      (shapeFields[3] = numberField(T('lobeDepth'), () => Math.round(design.shape.depth * 100), (v) => commit({ ...design, shape: cleanProfile({ ...design.shape, depth: v / 100 }) }), { min: 0, max: 30 }))),
    about('profileHelp', 'sculptHelp')),
  section('layout', T('layout'), true,
    keep(numberField(T('size'), () => settings.size, (v) => { settings.size = v; save(); }, { min: 10, max: 300 })),
    h('div', { class: 'lp-buttons', role: 'group', 'aria-label': T('layout') },
      ['rows', 'columns', 'organic'].map((k) => btn(T(`layout.${k}`), () => layOut(k)))),
    h('div', { class: 'lp-buttons' },
      btn(T('flattenAll'), () => flattenAll()),
      btn(T('relaxAll'), () => { commit({ ...design, net: N.relax(design.net, shape, null, settings.sym) }); announce(T('relaxed')); })),
    about('layoutHelp', 'flattenHelp')),
  section('symmetry', T('symmetry'), false,
    h('div', { class: 'lp-row' },
      keep(numberField(T('repeat'), () => settings.sym.n, (v) => { settings.sym.n = Math.round(v); save(); jigNote.refresh(); if (settings.jig.show) updateRender(); }, { min: 1, max: 24 }))),
    keep(checkField(T('mirror'), () => settings.sym.mirror, (v) => { settings.sym.mirror = v; save(); })),
    about('symmetryHelp')),
  section('show', T('show'), false,
    keep(checkField(T('solid'), () => settings.solid, (v) => { settings.solid = v; save(); showMesh(); })),
    keep(checkField(T('ghost'), () => settings.ghost, (v) => { settings.ghost = v; save(); view.setGhost(v); })),
    keep(checkField(T('labels'), () => settings.labels, (v) => { settings.labels = v; save(); showLabels(); }))),
  h('div', { class: 'lp-buttons lp-start-over' }, btn(T('startOver'), () => startOver())),
);

// Pattern tab
const totals = h('dl', { class: 'lp-totals' });
const sheet = h('div', { class: 'lp-sheet' });
const printArea = h('div', { class: 'lp-print', 'aria-hidden': 'true' });
// The finished lamp: shown while the Pattern panel is open.
// Foil width: a drop-down of the widths sold. How far it comes onto each
// face follows from it and the glass's thickness, and shows under it.
const tapeSelect = h('select', {}, TAPES.map(([w, inch]) => h('option', { value: String(w) }, T('render.tapeOption', { inch, mm: fmt(w, 1) }))));
tapeSelect.addEventListener('change', () => { settings.render.tape = Number(tapeSelect.value); save(); showMesh(); tapeField.refresh(); });
const tapeNote = h('p', { class: 'lp-help', id: uid('tape') });
tapeSelect.setAttribute('aria-describedby', tapeNote.id);
const tapeField = keep(h('div', {}, field(T('render.tape'), tapeSelect), tapeNote));
tapeField.refresh = () => { tapeSelect.value = String(settings.render.tape); tapeNote.textContent = T('render.tapeHelp', { v: fmt(foilOver(), 1) }); };
tapeField.refresh();
const renderFields = [
  keep(checkField(T('render.on'), () => settings.render.on, (v) => { settings.render.on = v; save(); updateRender(); refreshFields(); })),
  tapeField,
];
// The piece holder: a 3D printed jig the glass sits on while it's tacked.
const jigSet = (k) => (v) => { settings.jig[k] = v; save(); jigCache = null; updateRender(); jigNote.refresh(); };
// Whole, or some of the lamp's repeats (segments) in a row: the pieces of
// those segments, every edge held, so a turn of one segment fits the
// holder to the next ones (tack, turn the lamp, tack again).
const jigSpan = () => { const n = settings.sym.n, k = settings.jig.span; return k > 0 && k < n ? k : 0; };
const jigNote = h('p', { class: 'lp-help' });
// Shown once the holder is made, if a held piece has too little draft to
// lift straight out (under 10°).
const jigWarn = h('p', { class: 'lp-help', role: 'status', hidden: true });
jigNote.refresh = () => {
  const k = jigSpan(), n = settings.sym.n;
  jigNote.textContent = k ? T('jig.holds', { k, n }) : T('jig.holdsAll', { n });
};
jigNote.refresh();
const jigFields = h('div', {},
  keep(checkField(T('jig.show'), () => settings.jig.show, jigSet('show'))),
  h('div', { class: 'lp-row' },
    keep(numberField(T('jig.width'), () => settings.jig.width, jigSet('width'), { min: 2, max: 30, step: 0.5 })),
    keep(numberField(T('jig.wall'), () => settings.jig.wall, jigSet('wall'), { min: 0.8, max: 10, step: 0.2 })),
    keep(numberField(T('jig.depth'), () => settings.jig.depth, jigSet('depth'), { min: 2, max: 60, step: 1 }, T('jig.depthHelp'))),
    keep(numberField(T('jig.clear'), () => settings.jig.clear, jigSet('clear'), { min: 0, max: 40, step: 0.5 }, T('jig.clearHelp'))),
    keep(numberField(T('jig.gap'), () => settings.jig.gap, jigSet('gap'), { min: 0, max: 20, step: 0.5 }, T('jig.gapHelp')))),
  keep(checkField(T('jig.ridge'), () => settings.jig.ridge, jigSet('ridge'))),
  keep(numberField(T('jig.span'), () => settings.jig.span, (v) => jigSet('span')(Math.round(v)), { min: 0, max: 24, step: 1 }, T('jig.spanHelp'))),
  jigNote,
  jigWarn,
  h('div', { class: 'lp-buttons' }, btn(T('jig.download'), downloadJig, 'btn btn-primary')),
);
const renderNote = h('p', { class: 'lp-help', hidden: true }, T('render.none'));
const patternTab = h('div', {},
  section('glass', T('glass'), true,
    h('div', { class: 'lp-row' },
      keep(numberField(T('thickness'), () => settings.glass.thickness, (v) => { settings.glass.thickness = v; recomputeSetting(); tapeField.refresh(); }, { min: 0, max: 20, step: 0.1 })),
      keep(numberField(T('gap'), () => settings.glass.gap, (v) => { settings.glass.gap = v; recomputeSetting(); }, { min: 0, max: 10, step: 0.1 })),
      keep(numberField(T('round'), () => settings.glass.round, (v) => { settings.glass.round = v; recomputeSetting(); }, { min: 0, max: 20, step: 0.5 })),
      keep(numberField(T('fit'), () => settings.glass.fit, (v) => { settings.glass.fit = v; recomputeSetting(); }, { min: 0, max: 5, step: 0.5 }))),
    about('refHelp', 'gapHelp', 'roundHelp', 'fitHelp')),
  section('render', T('render'), true, ...renderFields, renderNote, about('render.help')),
  section('sheet', T('sheet'), true,
    totals,
    h('div', { class: 'lp-buttons' }, btn(T('download'), () => download(), 'btn btn-primary'), btn(T('print'), () => printPattern())),
    sheet,
    about('sheetHelp')),
  section('outlines', T('outlines'), false,
    h('div', { class: 'lp-buttons' }, btn(T('outlines.download'), () => downloadOutlines()), btn(T('outlines.open'), () => openInSvgPanels())),
    about('outlinesHelp')),
  section('jig', T('jig'), false, jigFields, about('jig.help')),
);

// Designs tab: design files, and designs kept in this browser's local
// storage (on this device only: not uploaded, no account).
let designName = saving ? String(store.get('name') || '') : '';
// The browser-saved design the one on screen was opened from or saved as.
let currentId = saving ? store.get('current') : null;
const nameInput = h('input', { type: 'text', maxlength: 120, autocomplete: 'off', spellcheck: 'false', placeholder: T('file.untitled') });
nameInput.value = designName;
const setName = (v) => { designName = v.trim().slice(0, 120); nameInput.value = designName; if (saving) store.set('name', designName); };
nameInput.addEventListener('change', () => setName(nameInput.value));
const fileInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true, tabindex: '-1', 'aria-hidden': 'true' });
fileInput.addEventListener('change', async () => {
  const f = fileInput.files[0];
  fileInput.value = '';
  if (!f) return;
  let o = null;
  try { if (f.size < 20e6) o = JSON.parse(await f.text()); } catch { o = null; }
  if (openData(o, f.name.replace(/(\.lamp)?\.json$/i, ''))) { currentId = null; if (saving) store.remove('current'); renderLocal(); }
});
const designFile = () => toFile(design, settings, N.compactNet, compactTints, designName);
function saveDesignFile() {
  saveFile(new Blob([JSON.stringify(designFile())], { type: 'application/json' }), fileName(designName));
  announce(T('file.saved'));
}
function openDesignFile() { fileInput.click(); }
// A design from a file (or the browser): its lines replace the lamp's, which
// Undo brings back; its symmetry, glass and holder settings come with it.
function openData(o, fallback = '') {
  const r = fromFile(o);
  if (!r.ok) { announce(T(`file.${r.error}`, { v: r.version })); return false; }
  const prev = structuredClone(settings);
  const s = r.settings;
  Object.assign(settings, cleanSettings({
    ...settings, ...s,
    jig: { ...settings.jig, ...(s.jig || {}), show: settings.jig.show },
    render: { ...settings.render, ...(s.render || {}), on: settings.render.on },
  }));
  const d = loadDesign(r.design);
  if (!d) { Object.assign(settings, prev); announce(T('file.damaged')); return false; }
  select([], true);
  jigCache = null;
  commit(d);
  jigNote.refresh();
  updateRender();
  setName(r.name || fallback);
  announce(T('file.opened', { name: designName || T('file.untitled') }));
  return true;
}
const localIndex = () => { const a = saving ? store.get('designs', []) : []; return Array.isArray(a) ? a.filter((d) => d && typeof d.id === 'string' && typeof d.name === 'string') : []; };
const localList = h('ul', { class: 'lp-designs' });
const when = (iso) => { const d = new Date(iso); return Number.isNaN(+d) ? '' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }); };
function renderLocal() {
  const list = localIndex();
  localList.replaceChildren(...(list.length ? list.map((d) => h('li', { class: d.id === currentId ? 'lp-design is-current' : 'lp-design' },
    h('span', { class: 'lp-design-name' }, d.name),
    h('span', { class: 'lp-help lp-design-when' }, d.id === currentId ? T('local.current', { when: when(d.savedAt) }) : when(d.savedAt)),
    h('span', { class: 'lp-design-actions' },
      h('button', { type: 'button', class: 'btn', 'aria-label': T('local.openNamed', { name: d.name }), onclick: () => openLocal(d) }, T('local.open')),
      h('button', { type: 'button', class: 'btn', 'aria-label': T('local.deleteNamed', { name: d.name }), onclick: () => deleteLocal(d) }, T('local.delete'))),
  )) : [h('li', { class: 'lp-help' }, T('local.none'))]));
}
async function saveLocal() {
  if (!saving) { announce(T('local.off')); return; }
  const name = designName || T('file.untitled');
  const list = localIndex(), same = list.find((d) => d.name === name);
  if (same && same.id !== currentId && !(await confirmDialog({ title: T('local.replaceTitle'), body: T('local.replaceBody', { name }), confirmLabel: T('local.replace') }))) return;
  const id = same?.id || `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const f = designFile();
  if (!store.set(`design-${id}`, f)) { announce(T('local.full')); return; }
  store.set('designs', [{ id, name, savedAt: f.savedAt }, ...list.filter((d) => d.id !== id)]);
  currentId = id;
  store.set('current', id);
  if (!designName) setName(name);
  renderLocal();
  announce(T('local.saved', { name }));
}
function openLocal(d) {
  if (openData(store.get(`design-${d.id}`), d.name)) { currentId = d.id; store.set('current', d.id); renderLocal(); }
}
async function deleteLocal(d) {
  if (!(await confirmDialog({ title: T('local.deleteTitle'), body: T('local.deleteBody', { name: d.name }), confirmLabel: T('local.delete') }))) return;
  store.remove(`design-${d.id}`);
  store.set('designs', localIndex().filter((x) => x.id !== d.id));
  if (currentId === d.id) { currentId = null; store.remove('current'); }
  renderLocal();
  announce(T('local.deleted', { name: d.name }));
}
renderLocal();
const designsTab = h('div', {},
  field(T('file.name'), nameInput),
  fieldset(T('file'),
    h('p', { class: 'lp-help' }, T('file.help')),
    h('div', { class: 'lp-buttons' },
      btn(T('file.save'), saveDesignFile, 'btn btn-primary'),
      btn(T('file.open'), openDesignFile)),
    fileInput),
  fieldset(T('local'),
    h('p', { class: 'lp-help' }, T(saving ? 'local.help' : 'local.off')),
    h('div', { class: 'lp-buttons' }, btn(T('local.save'), saveLocal, 'btn btn-primary')),
    localList),
);

// Tabs
const tabs = [['lamp', lampTab], ['pattern', patternTab], ['designs', designsTab]];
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
  updateRender();
}
// The render shows while the Pattern panel is open; on a phone, where the
// options sheet covers the view, while Pattern is the tab picked in it.
function updateRender() {
  const shown = tabs[currentTab][0] === 'pattern' && (narrow.matches || panelOpen);
  const on = settings.render.on && shown;
  const ok = view.setRender(on);
  view.setJig(on && ok && settings.jig.show ? jigTris() : null);
  renderNote.hidden = ok;
  canvas.dataset.render = String(on && ok);
}
const tablist = h('div', { class: 'lp-tablist', role: 'tablist', 'aria-label': T('tabs') }, tabBtns);
tablist.addEventListener('keydown', (e) => {
  const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (d) { e.preventDefault(); showTab((currentTab + d + tabs.length) % tabs.length, true); }
  if (e.key === 'Home') { e.preventDefault(); showTab(0, true); }
  if (e.key === 'End') { e.preventDefault(); showTab(tabs.length - 1, true); }
});

// Keyboard shortcuts, listed in a dialog (? opens it).
const KEYS = ['tools', 'hole', 'sculpt', 'sides', 'size', 'turn', 'band', 'move', 'push', 'merge', 'split', 'curve', 'relax', 'multi', 'delete', 'escape', 'draw', 'view', 'pan', 'zoom', 'toggles', 'undo', 'file', 'help'];
// On wide screens the page fills the window, so the footer's text and
// source link are here instead.
const keysFoot = h('div', { class: 'sheet-foot lp-keys-foot' },
  h('p', {}, t('footer.text')),
  h('p', {}, h('a', { href: sourceUrl(SOURCE_PATH), rel: 'noreferrer' }, icon('source'), t('footer.source'))));
const keysDialog = h('dialog', { class: 'dialog lp-keys', 'aria-labelledby': 'lp-keys-title' },
  h('h2', { class: 'dialog-title', id: 'lp-keys-title' }, T('keys.title')),
  h('p', { class: 'lp-help lp-keys-intro' }, T('intro')),
  h('dl', { class: 'lp-keys-list' }, KEYS.flatMap((k) => [h('dt', {}, T(`kk.${k}`)), h('dd', {}, T(`kd.${k}`))])),
  h('div', { class: 'dialog-actions' }, h('span', { class: 'dialog-spacer' }), h('button', { type: 'button', class: 'btn btn-primary', onclick: () => keysDialog.close() }, T('keys.close'))),
  keysFoot);
document.body.append(keysDialog);
const keysBtn = h('button', { type: 'button', class: 'btn lp-keys-btn', 'aria-keyshortcuts': '?', onclick: () => keysDialog.showModal() }, ico('keys'), T('keys.open'));

const introEl = h('p', { class: 'lp-help lp-intro' }, T('intro'));
const side = h('div', { class: 'lp-side' });
const settingsEl = h('section', { class: 'lp-settings', 'aria-label': T('tabs') }, tablist, tabPanels);
const canvasWrap = h('div', { class: 'lp-canvas-wrap' }, canvas, ctxBar, penBar);
const stage = h('section', { class: 'lp-stage', 'aria-label': T('view') }, canvasWrap, viewHelp);
main.classList.add('lp-main');
main.append(h('h1', { class: 'tool-title' }, name), status, h('div', { class: 'lp' }, side, stage), printArea);

// Wide screens: the lamp fills the window, as in a design app. The tools
// run down the left, a bar along the top has the state, undo and the
// settings, and settings float over the lamp: the tool's on the left, the
// panels, shape and pattern on the right (opened from the top bar).
const toolBox = h('section', { class: 'lp-float lp-float-tool', 'aria-label': T('toolSettings') });
const boxBtns = tabs.map(([k], i) => h('button', {
  type: 'button', class: 'lp-top-btn', 'aria-expanded': 'false', 'aria-controls': 'lp-panel-box',
  onclick: () => togglePanel(i),
}, T(`tab.${k}`)));
const helpBtn = h('button', { type: 'button', class: 'lp-top-btn', 'aria-keyshortcuts': '?', 'aria-haspopup': 'dialog', onclick: () => keysDialog.showModal() }, T('help'));
const panelClose = h('button', { type: 'button', class: 'lp-pop-close lp-float-close', 'aria-label': T('closeSettings'), onclick: () => togglePanel(-1, true) }, ico('close'));
const panelTitle = h('h2', { class: 'lp-h2 lp-float-title', id: 'lp-panel-title' });
const panelBox = h('section', { class: 'lp-float lp-float-panel', id: 'lp-panel-box', 'aria-labelledby': 'lp-panel-title', hidden: true });
const topBar = h('div', { class: 'lp-top' });
let panelOpen = false;
function togglePanel(i, refocus = false, focus = true) {
  const open = i >= 0 && !(panelOpen && currentTab === i);
  panelOpen = open;
  panelBox.hidden = !open;
  if (open) { showTab(i); panelTitle.textContent = T(`tab.${tabs[i][0]}`); }
  boxBtns.forEach((b, k) => b.setAttribute('aria-expanded', String(open && k === currentTab)));
  updateRender();
  // The box's own tabs are hidden here (the top bar has them): focus goes to its panel.
  if (open && focus) { panelBox.scrollTop = 0; tabPanels[currentTab].focus({ preventScroll: true }); }
  else if (refocus) boxBtns[currentTab].focus();
  setInsets();
}
panelBox.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); togglePanel(-1, true); } });

// Phones: the tools sit in a row at the bottom and everything else goes in the
// options sheet.
const narrow = matchMedia('(max-width: 719px)');
function arrange() {
  if (narrow.matches) {
    panelOpen = false;
    toolbar.append(undoBtn, redoBtn, moreBtn);
    main.insertBefore(status, main.querySelector('.lp'));
    optSheet.body.prepend(toolPanel, settingsEl, keysBtn, introEl);
    main.insertBefore(toolbar, printArea);
    main.insertBefore(pop, toolbar);
    for (const el of [topBar, toolBox, panelBox]) el.remove();
  } else {
    closePop();
    pop.remove();
    optSheet.close();
    moreBtn.remove();
    topBar.replaceChildren(status, h('span', { class: 'lp-top-gap' }), undoBtn, redoBtn, h('span', { class: 'lp-top-sep', 'aria-hidden': 'true' }), ...boxBtns, helpBtn);
    toolBox.replaceChildren(toolPanel);
    panelBox.replaceChildren(h('div', { class: 'lp-float-head' }, panelTitle, panelClose), settingsEl);
    panelBox.hidden = !panelOpen;
    // Tab order: the bar, the tools and their settings, the lamp, then the panel.
    canvasWrap.prepend(topBar, toolbar, toolBox);
    canvasWrap.append(panelBox);
  }
}
narrow.addEventListener('change', () => { arrange(); setInsets(); updateRender(); });
const helpText = () => { viewHelp.textContent = T(narrow.matches ? 'viewHelp' : 'viewHelpWide'); };
narrow.addEventListener('change', helpText);
helpText();
arrange();
// The lamp centres between the tool settings and the panel box.
function setInsets() {
  if (narrow.matches) { view.setInsets(0, 0); return; }
  const w = canvas.getBoundingClientRect(), right = (el) => (el.isConnected && !el.hidden ? el.getBoundingClientRect() : null);
  const tb = right(toolBox), pb = right(panelBox);
  view.setInsets(tb ? tb.right - w.left : 0, pb ? w.right - pb.left : 0);
}
new ResizeObserver(setInsets).observe(canvas);
// The panels open at the start where there's room for them beside the lamp.
if (!narrow.matches && matchMedia('(min-width: 1200px)').matches) togglePanel(0, false, false);


// Design changes --------------------------------------------------------

function layOut(kind) {
  select([], true);
  commit({ ...design, net: layoutNet(shape, design.shape, kind, editOpts()) });
  announce(T('laidOut'));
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
  showBare();
}
// Sculpting shows the bare shape, shaded, with the lead lines drawn on it:
// the pieces would hide the bumps. The pieces come back with any other tool.
let wiresFor = null;
function showBare() {
  const on = settings.tool === 'sculpt';
  view.setBare(on);
  if (!on) { view.setWires(null); return; }
  const net = design.net;
  if (wiresFor?.net !== net || wiresFor.shape !== shape) {
    const list = net.edges.map((e) => {
      const a = net.nodes[e.a], b = net.nodes[e.b], dth = N.wpi(b.th - a.th), n = 6;
      const Q = Array.from({ length: n + 1 }, (_, k) => ({ th: a.th + (dth * k) / n, t: a.t + ((b.t - a.t) * k) / n }));
      return { pts: Q.map(surf), n: Q.map((q) => shape.frame(q.th, Math.min(1, Math.max(0, q.t))).n) };
    });
    wiresFor = { net, shape, list };
  }
  view.setWires(wiresFor.list);
}

function refreshFields() {
  fields.forEach((f) => f.refresh());
  profileEditor.set(design.shape.pts);
  shapeFields.forEach((f) => f.refresh());
  undoBtn.disabled = !past.length;
  redoBtn.disabled = !future.length;
}

function commit(next, base = design) {
  // Lines cut off from the rest are joined up, so no ring is left blank.
  if (next.net !== base.net) {
    const sh = next.shape === base.shape ? shape : buildShape(next.shape);
    next = { ...next, net: N.mend(next.net, sh, settings.sym) };
    // Every piece takes the colour of the piece its middle was in.
    if (next.tints === base.tints) next.tints = carryTints(base.net, next.net, sh, base.tints);
  }
  past.push(base);
  if (past.length > 60) past.shift();
  future.length = 0;
  const shapeChanged = next.shape !== design.shape;
  design = next;
  if (shapeChanged || next.shape !== base.shape) setShape();
  changed();
}
function changed() {
  showBare();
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

// The mesh and pattern are worked out in a Worker, so the page never waits
// on them: lines being dragged follow the pointer however big the lamp is,
// and the pieces catch up as fast as they can be worked out (one job at a
// time, always the latest design). Without Workers, on the page: a drag on
// a big lamp then redoes them only every few frames, and in full when it's
// dropped. The cutting sheet waits until editing pauses.
let rev = 0, computeFrame = 0, computeTimer = 0, sheetTimer = 0, computeCost = 0, computeEnd = 0;
let worker = null, job = null;
try {
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const j = job;
    job = null;
    if (!j || e.data.id !== j.id) return;
    if (e.data.error) failed(j.id, e.data.error);
    else finish(j.id, { net: j.net, verts: e.data.verts, faces: e.data.faces, pattern: e.data.pattern });
    if (rev !== j.id && !computeFrame) computeFrame = requestAnimationFrame(runCompute);
  };
  // A Worker that can't start (or breaks): back to working on the page.
  worker.onerror = (e) => {
    e.preventDefault?.();
    worker = null;
    job = null;
    if (!computeFrame) computeFrame = requestAnimationFrame(runCompute);
  };
} catch { worker = null; }
function requestCompute() {
  rev++;
  // Only a result for the current design counts as ready (tests wait on this).
  delete canvas.dataset.ready;
  if (computeFrame || computeTimer || job) return;
  const wait = !worker && drag && computeCost > 30 ? computeEnd + Math.max(150, 2 * computeCost) - performance.now() : 0;
  if (wait > 0) computeTimer = setTimeout(() => { computeTimer = 0; if (!computeFrame) computeFrame = requestAnimationFrame(runCompute); }, wait);
  else computeFrame = requestAnimationFrame(runCompute);
}
function runCompute() {
  computeFrame = 0;
  if (job) return;
  const id = rev;
  if (worker) {
    job = { id, net: design.net };
    worker.postMessage({ id, design: { shape: design.shape, net: design.net, tints: design.tints }, glass: settings.glass });
    return;
  }
  const started = performance.now();
  let r;
  try {
    const mesh = computeMesh(design, {}, shape);
    const pattern = buildPattern(mesh, settings.glass);
    pattern.totals.drift = drift(shape, mesh);
    r = { net: design.net, verts: mesh.verts, faces: mesh.faces, pattern };
  } catch (err) {
    failed(id, err.message);
    return;
  }
  computeEnd = performance.now();
  computeCost = computeCost ? 0.7 * computeCost + 0.3 * (computeEnd - started) : computeEnd - started;
  finish(id, r);
}
function failed(id, error) {
  status.textContent = T('failed', { error });
  if (id === rev) canvas.dataset.ready = String(id);
}
function finish(id, r) {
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
  if (id === rev) canvas.dataset.ready = String(id);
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
  view.setMesh({ verts: r.verts, faces: r.faces, warn: r.pattern.pieces.map((p) => p.warn.length > 0), solids, pieces: r.pattern.pieces, glass: { ...settings.glass, foil: foilOver() } });
  if (settings.jig.show) updateRender();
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
    onclick: () => showPiece(p),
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
  tint: (id) => colourName(id),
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
  saveSvg(svg, 'lamp-pattern.svg');
}
// Every piece as a bare outline, for svg panels or any cutting program.
function downloadOutlines() {
  if (result) saveSvg(piecesSVG(result.pattern), 'lamp-pieces.svg');
}
// svg panels opens with the outlines, handed over in the link (after the #,
// so it never leaves the browser); the two tools share no saved state.
async function openInSvgPanels() {
  if (!result) return;
  const url = `../svg-panels/${await encodeHandoff('svg', piecesSVG(result.pattern))}`;
  writeNow();
  const w = window.open(url, '_blank');
  if (w) w.opener = null; else location.assign(url);
}
// The jig for the lamp as it is, worked out again only when it changes.
let jigCache = null, jigOf = null, jigKey = '';
function jigTris() {
  if (!result) return null;
  // The segments that will be printed (the first few in a row), or the whole.
  const k = jigSpan(), key = `${k}/${settings.sym.n}`;
  if (jigOf !== result || !jigCache || jigKey !== key) {
    const pieces = result.pattern.pieces;
    let hold = null;
    if (k) { const seg = segmentsOf(pieces, settings.sym.n); hold = new Set(); pieces.forEach((p, i) => { if (seg[i] >= 0 && seg[i] < k) hold.add(p.face ?? i); }); }
    jigCache = buildJig(result, pieces, settings.glass, settings.jig, hold);
    jigOf = result; jigKey = key;
    const stuck = jigCache.length > 0 && jigCache.margin < 0.17;
    jigWarn.hidden = !stuck;
    jigWarn.textContent = stuck ? T('jig.stuck', { deg: Math.max(0, Math.round((Math.asin(Math.max(-1, Math.min(1, jigCache.margin))) * 180) / Math.PI)) }) : '';
  }
  return jigCache;
}
function downloadJig() {
  if (!result) return;
  const tris = jigTris(), k = jigSpan();
  if (!tris || !tris.length) { announce(T('jig.none')); return; }
  saveFile(new Blob([stl(tris)], { type: 'model/stl' }), k ? `lamp-jig-${k}-of-${settings.sym.n}.stl` : 'lamp-jig.stl');
}
function saveSvg(svg, file) { saveFile(new Blob([svg], { type: 'image/svg+xml' }), file); }
function saveFile(blob, file) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: file });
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
function announce(text) { status.textContent = text; }

// Stamp and Draw make glass, or holes: places with no glass at all.
function setHole(v) {
  settings.hole = v;
  save();
  refreshFields();
  announce(T(v ? 'holeNow' : 'glassNow'));
}

// Shape coordinates of the point x, y mm from `at` in the shade's tangent
// plane (x along e1, y along e2). Past a rim, t runs past 0 or 1.
function tangentToShape(at, x, y) {
  const f = shape.frame(at.th, at.t);
  const gth = dot(shape.dth(at.th, at.t), f.e1) || 1, gt = dot(shape.dt(at.th, at.t), f.e2) || 1;
  return { th: wrap(at.th + x / gth), t: at.t + y / gt };
}
// Points counter-clockwise seen from outside.
function ccw(pts) {
  const m = N.metric(shape, pts[0]), P = pts.map((q) => m(q));
  let a = 0;
  P.forEach((p, i) => { const q = P[(i + 1) % P.length]; a += p[0] * q[1] - q[0] * p[1]; });
  return a < 0 ? pts.slice().reverse() : pts;
}
// Millimetres on the shade per CSS pixel on screen, at q.
function mmPerPx(q) {
  const f = shape.frame(q.th, q.t), a = view.toClient(f.p), b = view.toClient(add(f.p, mul(f.e1, 10)));
  return 10 / Math.max(0.1, Math.hypot(b[0] - a[0], b[1] - a[1]));
}
const surf = (q) => shape.point(q.th, Math.min(1, Math.max(0, q.t)));

const stampPoly = (hit, dir) => {
  const { sides, width, turn, follow } = settings.stamp;
  let a = Math.PI / 2;
  if (follow && dir) {
    const f = shape.frame(hit.th, hit.t);
    a = Math.atan2(dot(dir, f.e2), dot(dir, f.e1));
  }
  return regularPolygon(sides, width, a + turn * deg);
};
const stampOutline = (hit, dir) => ccw(stampPoly(hit, dir).map(([x, y]) => tangentToShape(hit, x, y)));
const stampSpacing = () => {
  const { sides, width } = settings.stamp;
  return sides % 2 ? width / 2 + width / 2 / Math.cos(Math.PI / sides) : width;
};
const eraseRadius = () => settings.erase.radius;
const minArea = () => 0.06 * settings.size * settings.size;

function snap(hit, width = settings.stamp.width) {
  const tol = (width * 0.3) / Math.max(1, shape.radius(hit.th, hit.t));
  return { ...hit, th: N.snapMirror(hit.th, settings.sym, tol) };
}

// Stamp, Erase and Sculpt work in strokes: press, drag, let go.
function applyAt(d, hit, dir) {
  const tool = settings.tool, sym = settings.sym;
  if (tool === 'stamp') return { ...d, net: N.stampOutline(d.net, shape, stampOutline(hit, dir), { sym, hole: settings.hole, minArea: minArea() }) };
  if (tool === 'erase') { markErase(hit); return d; }
  if (tool === 'paint') return paintAt(d, hit);
  if (tool === 'sculpt') return { ...d, shape: E.sculptDab(d.shape, shape, hit.th, hit.t, { ...settings.sculpt, strength: settings.sculpt.strength * dabShare }, sym) };
  return d;
}

// Paint gives the piece under the brush (and its copies) the colour picked;
// clear glass takes the colour away.
function paintAt(d, hit) {
  const fi = N.faceAt(d.net, shape, hit);
  if (fi < 0 || N.holeFaces(d.net, shape).has(fi)) return d;
  const c = settings.paint.colour === 'clear' ? null : settings.paint.colour;
  const tints = setTint(d.net, shape, d.tints, fi, c, settings.sym);
  return tints === d.tints ? d : { ...d, tints };
}
function paintSel() {
  const pieces = resolved().filter((r) => r.kind === 'piece');
  if (!pieces.length) return;
  const c = settings.paint.colour === 'clear' ? null : settings.paint.colour;
  let tints = design.tints;
  for (const r of pieces) tints = setTint(design.net, shape, tints, r.i, c, settings.sym);
  if (tints === design.tints) return;
  commit({ ...design, tints });
  announce(T('painted', { colour: colourName(settings.paint.colour) }));
}
function setColour(id) {
  settings.paint.colour = id;
  save();
  refreshFields();
  announce(T('colourNow', { colour: colourName(id) }));
}

// Erase marks the nodes its brush passes over (and their copies) and they
// go when it's let go, so what goes shows first: each as deleting a node
// does (the lines either side become one, as in a vector drawing app, or
// it joins its nearest neighbour). Points inside a curve aren't nodes.
function eraseHits(hit) {
  const net = design.net, inner = N.runs(net).at, r = eraseRadius(), out = [];
  for (const g of N.transforms(settings.sym)) {
    const c = surf(g.f(hit));
    net.nodes.forEach((n, i) => { if (inner[i] < 0 && dist(nodePos(i), c) < r) out.push(i); });
  }
  return out;
}
function markErase(hit) {
  if (!stroke) return;
  for (const i of eraseHits(hit)) stroke.erase.add(i);
}
const eraseOverlays = () => (stroke?.erase ? [...stroke.erase].map((i) => ({ node: nodePos(i), active: true })) : []);
let stroke = null;
// Sculpt dabs go down a quarter of the brush apart and add up along a
// stroke; each adds its share, so one stroke (or one click) raises the
// middle by about the strength set.
const DAB = 0.25;
const dabShare = DAB / (16 / 15);
function startStroke(hit) {
  stroke = { base: design, pts: [settings.tool === 'stamp' ? snap(hit) : hit], erase: settings.tool === 'erase' ? new Set() : null };
  design = applyAt(design, stroke.pts[0], null);
  view.setOverlays(previewAt(stroke.pts[0]));
  // While sculpting the view shows the bare shape: the pieces are worked out
  // once the stroke ends.
  if (settings.tool === 'sculpt') setShape();
  else requestCompute();
}
function extendStroke(hit) {
  const last = stroke.pts[stroke.pts.length - 1];
  const P = shape.point(last.th, last.t), Q = shape.point(hit.th, hit.t), d = dist(P, Q);
  const spacing = settings.tool === 'stamp' ? stampSpacing() : settings.tool === 'sculpt' ? settings.sculpt.radius * DAB : settings.tool === 'paint' ? 5 : eraseRadius() * 0.5;
  if (d < spacing) return;
  const f = spacing / d;
  let next = { th: wrap(last.th + N.wpi(hit.th - last.th) * f), t: last.t + (hit.t - last.t) * f };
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
  view.setOverlays(previewAt(next));
  if (settings.tool === 'sculpt') setShape();
  else requestCompute();
  if (d - spacing >= spacing) extendStroke(hit);
}
function endStroke() {
  const { base, pts } = stroke;
  if (stroke.erase) {
    const ids = [...stroke.erase];
    stroke = null;
    view.setOverlays(restOverlays());
    if (!ids.length) return;
    const next = N.dissolveNodes(base.net, shape, ids, settings.sym);
    if (next === base.net) { announce(T('deleteNo')); return; }
    commit({ ...base, net: next });
    announce(T('erased', { n: ids.length }));
    return;
  }
  // A click is a stroke of one dab: the rest of its share goes on now.
  if (settings.tool === 'sculpt' && pts.length === 1 && settings.sculpt.mode !== 'smooth') {
    design = { ...design, shape: E.sculptDab(design.shape, shape, pts[0].th, pts[0].t, { ...settings.sculpt, strength: settings.sculpt.strength * (1 - dabShare) }, settings.sym) };
  }
  stroke = null;
  view.setOverlays(restOverlays());
  if (design === base) return;
  const next = design;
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
  if (!hit) return restOverlays();
  const tool = settings.tool, G = N.transforms(settings.sym);
  if (tool === 'stamp') {
    const pts = stampOutline(snap(hit), null);
    return G.map((g, k) => ({ pts: pts.map((q) => surf(g.f(q))), dash: k > 0 }));
  }
  if (tool === 'erase') {
    // The brush, and the nodes it would take (or has marked so far).
    const marked = stroke?.erase ? eraseOverlays() : eraseHits(hit).map((i) => ({ node: nodePos(i), active: true }));
    return [...nodeOverlays(), ...marked, ...G.map((g) => { const q = g.f(hit); return { pts: circle(q.th, q.t, eraseRadius()), dash: true }; })];
  }
  if (tool === 'sculpt') {
    const r = settings.sculpt.radius;
    return G.map((g) => { const q = g.f(hit); return { pts: circle(q.th, q.t, r), dash: true }; });
  }
  if (tool === 'paint') {
    const fi = N.faceAt(design.net, shape, hit);
    return fi < 0 ? [] : pieceCopies(design.net, fi).map((f, k) => ({ pts: pieceOutline(design.net, f), dash: k > 0 }));
  }
  if (tool === 'fill') {
    const fi = N.faceAt(design.net, shape, hit);
    if (fi < 0) return [];
    return [...pieceCopies(design.net, fi).map((f, k) => ({ pts: pieceOutline(design.net, f), dash: k > 0 })), ...fillPreview(fi)];
  }
  return restOverlays();
}
// The lines a fill would add to piece fi, dashed, so its amount shows
// before the click. Worked out once per piece and setting.
let fillPreviewKey = '', fillPreviewLines = [];
function fillPreview(fi) {
  const key = `${fi}|${settings.fill.by}|${settings.fill.count}|${settings.size}`;
  // Until flat takes a few tries of working out the glass: too slow to
  // show on every move.
  if (settings.fill.by === 'flat') return [];
  if (key !== fillPreviewKey || fillPreviewNet !== design.net) {
    fillPreviewKey = key;
    fillPreviewNet = design.net;
    const before = design.net, after = fillPiece(before, fi);
    const has = new Set(before.edges.map((e) => { const a = before.nodes[e.a], b = before.nodes[e.b]; return lineKey(a, b); }));
    fillPreviewLines = after === before ? [] : after.edges
      .map((e) => [after.nodes[e.a], after.nodes[e.b]])
      .filter(([a, b]) => !has.has(lineKey(a, b)))
      .map(([a, b]) => ({ pts: [surf(a), surf(b)], open: true, dash: true }));
  }
  return fillPreviewLines;
}
let fillPreviewNet = null;
const lineKey = (a, b) => [a, b].map((q) => `${q.th.toFixed(5)},${q.t.toFixed(5)}`).sort().join('|');
const circle = (th, t, r) => {
  const f = shape.frame(th, t);
  return Array.from({ length: 28 }, (_, k) => add(f.p, add(mul(f.e1, r * Math.cos((k * TAU) / 28)), mul(f.e2, r * Math.sin((k * TAU) / 28)))));
};

// Selecting nodes, lines and pieces -----------------------------------------

// The selection, kept by where things are (indices change with every edit
// that adds or takes away lines): { kind: 'node', q }, { kind: 'line', a, b }
// or { kind: 'piece', q } with q a point inside the piece.
let sel = [];
let multiMode = false;
const pos = (n) => ({ th: n.th, t: n.t });
const edgeOf = (net, a, b) => net.edges.findIndex((e) => (e.a === a && e.b === b) || (e.a === b && e.b === a));
// A line of a curve stands for the whole curve: its first line.
const runOf = (net, k) => { const R = N.runs(net); return R.list[R.of[k]]; };
const canon = (net, pick) => (pick?.kind === 'line' ? { kind: 'line', i: runOf(net, pick.i).edges[0] } : pick);
const isCurve = (run) => run.nodes.length > 2;
function refOf(net, kind, i) {
  if (kind === 'node') return { kind, q: pos(net.nodes[i]) };
  if (kind === 'line') { const e = net.edges[runOf(net, i).edges[0]]; return { kind, a: pos(net.nodes[e.a]), b: pos(net.nodes[e.b]) }; }
  return { kind, q: N.insidePoint(net, shape, i) };
}
function find(net, r) {
  if (r.kind === 'node') return N.nodeAt(net, r.q, 1e-7);
  if (r.kind === 'line') {
    const a = N.nodeAt(net, r.a, 1e-7), b = N.nodeAt(net, r.b, 1e-7);
    return a < 0 || b < 0 ? -1 : edgeOf(net, a, b);
  }
  return N.faceAt(net, shape, r.q);
}
// The selection as indices into the current lines: { kind, i }.
const resolved = () => sel.map((r) => ({ kind: r.kind, i: find(design.net, r) })).filter((r) => r.i >= 0);
const keepSel = (net, R) => { sel = R.map((r) => refOf(net, r.kind, r.i)); };
// The nodes a selection moves: a node, a line's ends, a piece's corners.
function nodesOf(net, R) {
  const out = new Set(), F = N.faces(net, shape);
  for (const r of R) {
    if (r.kind === 'node') out.add(r.i);
    else if (r.kind === 'line') runOf(net, r.i).nodes.forEach((i) => out.add(i));
    else F[r.i]?.v.forEach((v) => out.add(v));
  }
  return [...out];
}
function select(list, quiet = false) {
  sel = list;
  showSelection();
  if (!quiet) announce(selText());
}
function toggle(pick) {
  pick = canon(design.net, pick);
  const R = resolved(), at = R.findIndex((r) => r.kind === pick.kind && r.i === pick.i);
  keepSel(design.net, at >= 0 ? R.filter((_, k) => k !== at) : [...R, pick]);
  showSelection();
  announce(selText());
}
const lineLength = (net, e) => dist(surf(net.nodes[e.a]), surf(net.nodes[e.b]));
function selText() {
  const R = resolved(), net = design.net;
  if (!R.length) return T('sel.none');
  if (R.length > 1) return T('sel.many', { n: R.length });
  const r = R[0];
  if (r.kind === 'node') { const n = net.nodes[r.i]; return T(n.rim >= 0 ? 'sel.rimNode' : 'sel.node', { d: fmt(n.d || 0, 1) }); }
  if (r.kind === 'line') {
    const run = runOf(net, r.i), l = run.edges.reduce((a, k) => a + lineLength(net, net.edges[k]), 0);
    return T(isCurve(run) ? 'sel.curve' : 'sel.line', { l: fmt(l, 0) });
  }
  const f = N.faces(net, shape)[r.i];
  return T(N.holeFaces(net, shape).has(r.i) ? 'sel.hole' : 'sel.piece', { n: f.v.length });
}

// Where a node is drawn: as worked out (pushed in or out to flatten the
// glass), or on the shade until that's done.
function nodePos(i) {
  const net = design.net;
  if (result && result.net === net) { const V = result.verts; return [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]]; }
  const n = net.nodes[i], f = shape.frame(n.th, n.t);
  return add(f.p, mul(f.n, n.d || 0));
}
// The shade's normal at every node, for hiding the ones round the back.
let normalsFor = null;
function normals() {
  const net = design.net;
  if (normalsFor?.net !== net || normalsFor.shape !== shape) normalsFor = { net, shape, n: net.nodes.map((q) => shape.frame(q.th, q.t).n) };
  return normalsFor.n;
}
const segDist2 = (x, y, a, b) => {
  const ux = b[0] - a[0], uy = b[1] - a[1], l2 = ux * ux + uy * uy;
  const s = l2 ? Math.max(0, Math.min(1, ((x - a[0]) * ux + (y - a[1]) * uy) / l2)) : 0;
  return Math.hypot(x - a[0] - ux * s, y - a[1] - uy * s);
};
// The node, line or piece under a client position: nodes first, then
// lines, then the piece (or hole) the point is in.
function pickAt(x, y, touch = false) {
  const net = design.net, Nn = normals();
  let best = null, bd = touch ? 22 : 12;
  const S = net.nodes.map((_, i) => {
    const p = nodePos(i);
    return view.facing(p, Nn[i]) ? view.toClient(p) : null;
  });
  const inner = N.runs(net).at;
  S.forEach((s, i) => {
    if (!s || inner[i] >= 0) return;
    const d = Math.hypot(s[0] - x, s[1] - y);
    if (d < bd) { bd = d; best = { kind: 'node', i }; }
  });
  if (best) return best;
  bd = touch ? 14 : 7;
  net.edges.forEach((e, i) => {
    if (!S[e.a] || !S[e.b]) return;
    const d = segDist2(x, y, S[e.a], S[e.b]);
    if (d < bd) { bd = d; best = { kind: 'line', i }; }
  });
  if (best) return best;
  const fi = pieceAt(x, y);
  return fi >= 0 ? { kind: 'piece', i: fi } : null;
}
function pieceAt(x, y) {
  const hit = view.pickClient(x, y);
  return hit ? N.faceAt(design.net, shape, hit) : -1;
}
// A piece and its copies (face indices, itself first).
function pieceCopies(net, fi) {
  const c = N.insidePoint(net, shape, fi), out = [fi];
  for (const g of N.transforms(settings.sym)) {
    const f = N.faceAt(net, shape, g.f(c));
    if (f >= 0 && !out.includes(f)) out.push(f);
  }
  return out;
}
const pieceOutline = (net, fi) => N.faces(net, shape)[fi].v.map((v) => (net === design.net ? nodePos(v) : surf(net.nodes[v])));

// Every node as a small ring; selected ones filled. The points inside a
// curve aren't nodes to see or pick: the curve is one line.
function curveNodes(net) {
  const at = N.runs(net).at, out = new Set();
  at.forEach((r, i) => { if (r >= 0) out.add(i); });
  return out;
}
function nodeOverlays(active = new Set()) {
  const Nn = normals(), skip = curveNodes(design.net), out = [];
  design.net.nodes.forEach((_, i) => { if (active.has(i) || !skip.has(i)) out.push({ node: nodePos(i), n: Nn[i], active: active.has(i) }); });
  return out;
}
// Holes have no glass, so their outlines are drawn.
function holeOverlays() {
  const net = design.net;
  return [...N.holeFaces(net, shape)].map((fi) => ({ pts: pieceOutline(net, fi), dash: true }));
}
// What the view shows for the tool with no pointer over the shade.
function restOverlays() {
  if (settings.tool === 'select') return selectionOverlays();
  if (settings.tool === 'draw') return drawOverlays();
  if (settings.tool === 'cut') return cutOverlays();
  // Erase works on nodes, so they show.
  if (settings.tool === 'erase') return nodeOverlays();
  return [];
}
function selectionOverlays() {
  const net = design.net, R = resolved(), out = holeOverlays(), active = new Set();
  const G = N.transforms(settings.sym);
  for (const r of R) {
    if (r.kind === 'node') {
      active.add(r.i);
      // Its copies, which move with it: a ring round each.
      for (const [j] of N.orbit(net, r.i, settings.sym)) if (j !== r.i) out.push({ copy: nodePos(j) });
    } else if (r.kind === 'line') {
      const run = runOf(net, r.i);
      for (const k of run.edges) {
        const e = net.edges[k], A = net.nodes[e.a], B = net.nodes[e.b];
        for (const g of G) {
          const j = edgeOf(net, N.nodeAt(net, g.f(A)), N.nodeAt(net, g.f(B)));
          if (j >= 0 && N.runs(net).of[j] !== N.runs(net).of[k]) out.push({ pts: [nodePos(net.edges[j].a), nodePos(net.edges[j].b)], open: true, dash: true });
        }
      }
      out.push({ pts: run.nodes.map(nodePos), open: true });
      if (R.length === 1 && isCurve(run)) out.push(...handleOverlays(net, run));
    } else {
      pieceCopies(net, r.i).forEach((f, k) => out.push({ pts: pieceOutline(net, f), dash: k > 0 }));
    }
  }
  return [...out, ...nodeOverlays(active)];
}

// A curve's two handles: from each end to its control point, as in a
// vector drawing app.
function handleOverlays(net, run) {
  const fit = N.fitRun(net, shape, run), last = run.nodes.length - 1;
  const h1 = surf(fit.to(fit.C[1])), h2 = surf(fit.to(fit.C[2]));
  return [
    { pts: [nodePos(run.nodes[0]), h1], open: true, dash: true, thin: true },
    { pts: [nodePos(run.nodes[last]), h2], open: true, dash: true, thin: true },
    { handle: h1 }, { handle: h2 },
  ];
}
// The handle of the selected curve under a client position, if any.
function handleAt(x, y) {
  const R = resolved();
  if (R.length !== 1 || R[0].kind !== 'line') return null;
  const net = design.net, run = runOf(net, R[0].i);
  if (!isCurve(run)) return null;
  const fit = N.fitRun(net, shape, run);
  for (const end of [1, 2]) {
    const [hx, hy] = view.toClient(surf(fit.to(fit.C[end])));
    if (Math.hypot(hx - x, hy - y) < 12) return { run, fit, end };
  }
  return null;
}

function showSelection() {
  if (settings.tool !== 'select') { ctxBar.hidden = true; return; }
  const R = resolved();
  if (R.length !== sel.length) keepSel(design.net, R);
  ctxBar.hidden = !R.length;
  if (R.length) {
    const kinds = new Set(R.map((r) => r.kind));
    CTX.forEach((b) => { b.hidden = ![...kinds].every((k) => b.kinds.includes(k)); });
    // Straighten only for a curve.
    const anyCurve = R.some((r) => r.kind === 'line' && isCurve(runOf(design.net, r.i)));
    for (const b of CTX) if (b.key === 'straight') b.hidden ||= !anyCurve;
    ctxInfo.textContent = selText();
  }
  ctxMulti.setAttribute('aria-pressed', String(multiMode));
  view.setOverlays(selectionOverlays());
}

// Changes to the selection --------------------------------------------------

// Pushes the selected nodes (and their copies) out or in.
function pushSel(dir, fine = false) {
  const net = design.net, ids = nodesOf(net, resolved());
  if (!ids.length) return;
  const by = dir * (fine ? 5 : 1), all = new Set();
  for (const i of ids) for (const [j] of N.orbit(net, i, settings.sym)) all.add(j);
  const nodes = net.nodes.map((n, i) => {
    if (!all.has(i)) return n;
    const { d: was, ...rest } = n, d = Math.max(-50, Math.min(50, (was || 0) + by));
    return d ? { ...rest, d } : rest;
  });
  commit({ ...design, net: { ...net, nodes } });
  announce(T('pushed', { d: fmt(nodes[ids[0]].d || 0, 1) }));
}

// Moves the selected nodes (and copies) a step across the shade, as far
// as they can go.
function moveSel(move) {
  const net = design.net, R = resolved();
  const ids = nodesOf(net, R);
  if (!ids.length) return;
  const n0 = net.nodes[ids[0]], [th, t] = stepFrom(n0.th, n0.t, move);
  const dth = N.wpi(th - n0.th), dt = t - n0.t;
  const r = moveNodes(net, ids, ids.map((i) => net.nodes[i]), dth, dt);
  if (r.f === 0) { announce(T('blocked')); return; }
  commit({ ...design, net: r.net });
  keepSel(r.net, R);
  showSelection();
  announce(r.f < 1 ? T('blocked') : selText());
}
// Nodes ids (starting from `start`) moved by dth, dt with their copies,
// from where they are now.
// A curve whose end moves comes along, as in a vector drawing app: the
// end's handle moves with it and the curve keeps its shape. `base` is the
// lines the move started from (the curves' shapes are taken from there).
function moveNodes(net, ids, start, dth, dt, weights = null, base = net) {
  const targets = ids.map((i, k) => { const s = start[k], w = weights ? weights[k] : 1; return [i, { th: wrap(s.th + dth * w), t: s.t + dt * w }]; });
  const moved = new Map(targets), R = N.runs(base), seen = new Set();
  for (const [i] of targets) {
    for (const k of N.adjacency(base)[i] || []) {
      const id = R.of[k];
      if (seen.has(id)) continue;
      seen.add(id);
      const run = R.list[id];
      if (!isCurve(run) || run.nodes.slice(1, -1).some((j) => moved.has(j))) continue;
      const fit = N.fitRun(base, shape, run), last = run.nodes.length - 1, C = fit.C.map((p) => p.slice());
      for (const [k2, end, h] of [[0, 0, 1], [last, 3, 2]]) {
        const q = moved.get(run.nodes[k2]);
        if (!q) continue;
        const p = fit.from(q, k2), d = [p[0] - fit.C[end][0], p[1] - fit.C[end][1]];
        C[end] = p;
        C[h] = [C[h][0] + d[0], C[h][1] + d[1]];
      }
      for (const [j, q] of N.runTargets(base, run, fit, C)) if (!moved.has(j)) targets.push([j, q]);
    }
  }
  return moveTo(net, targets);
}
// Nodes to places, with their copies.
function moveTo(net, targets) {
  const moves = new Map();
  for (const [i, q] of targets) for (const [j, p] of N.dragTargets(net, i, q, settings.sym)) if (!moves.has(j)) moves.set(j, p);
  return N.moveNodes(net, shape, [...moves]);
}

function mergeSel() {
  const R0 = resolved();
  if (R0.length && R0.every((r) => r.kind === 'node')) { mergeNodesSel(R0); return; }
  const net = design.net, pieces = R0.filter((r) => r.kind === 'piece');
  if (pieces.length < 2) { announce(T('mergeTwo')); return; }
  const keep = sel.find((r) => r.kind === 'piece');
  const next = N.mergeFaces(net, shape, pieces.map((r) => r.i), settings.sym);
  if (next === net) { announce(T('mergeApart')); return; }
  commit({ ...design, net: next });
  select([{ kind: 'piece', q: keep.q }], true);
  announce(T('merged'));
}
// Nodes merge into one, in their middle, as joining nodes does in a vector
// drawing app.
function mergeNodesSel(R) {
  if (R.length < 2) { announce(T('mergeTwoNodes')); return; }
  const net = design.net, next = N.mergeNodes(net, shape, R.map((r) => r.i), settings.sym);
  if (next === net) { announce(T('mergeNodesNo')); return; }
  commit({ ...design, net: next });
  // The merged node stays selected.
  const q = mergedSpot(net, next, R.map((r) => r.i));
  select(q ? [{ kind: 'node', q }] : [], true);
  announce(T('nodesMerged'));
}
// Where merged nodes ended up: the node in the new lines none of the old
// ones were at.
function mergedSpot(before, after, ids) {
  const fresh = after.nodes.find((n) => N.nodeAt(before, n, 1e-9) < 0);
  if (fresh) return pos(fresh);
  // Merged onto one of them (a rim node, say): that one.
  const kept = ids.map((i) => before.nodes[i]).find((n) => N.nodeAt(after, n, 1e-9) >= 0);
  return kept ? pos(kept) : null;
}
function splitSel() {
  const net = design.net, all = resolved().filter((r) => r.kind === 'line');
  if (!all.length) return;
  // A curve splits at its middle point, which becomes a node of its own.
  const curves = all.map((r) => runOf(net, r.i)).filter(isCurve);
  if (curves.length) {
    const mids = curves.map((run) => run.nodes[Math.floor(run.nodes.length / 2)]), cut = new Set();
    for (const i of mids) for (const [j] of N.orbit(net, i, settings.sym)) cut.add(j);
    const nodes = net.nodes.map((n, i) => { if (!cut.has(i)) return n; const { cv, ...rest } = n; return rest; });
    const next = { ...net, nodes };
    commit({ ...design, net: next });
    select(mids.map((i) => ({ kind: 'node', q: pos(next.nodes[i]) })), true);
    announce(T('split'));
    return;
  }
  const lines = all;
  const mids = lines.map((r) => { const e = net.edges[r.i], A = net.nodes[e.a], B = net.nodes[e.b]; return { th: wrap(A.th + N.wpi(B.th - A.th) / 2), t: (A.t + B.t) / 2 }; });
  const next = N.splitLines(net, shape, lines.map((r) => r.i), settings.sym);
  commit({ ...design, net: next });
  select(mids.map((q) => ({ kind: 'node', q: pos(next.nodes[N.nodeAt(next, q, 1e-6)] || q) })), true);
  announce(T('split'));
}
function curveSel(dir) {
  const lines = resolved().filter((r) => r.kind === 'line');
  if (!lines.length) return;
  // A curve bends further (or back), its middle pushed sideways.
  const run = runOf(design.net, lines[0].i);
  if (isCurve(run)) {
    const net = design.net, fit = N.fitRun(net, shape, run), C = fit.C;
    const ch = [C[3][0] - C[0][0], C[3][1] - C[0][1]], len = Math.hypot(...ch) || 1;
    const by = 0.08 * len * dir, d = [(ch[1] / len) * by, (-ch[0] / len) * by];
    const r = moveTo(net, N.runTargets(net, run, fit, N.bendAt(C, 0.5, d)));
    if (r.f === 0) { announce(T('blocked')); return; }
    commit({ ...design, net: r.net });
    keepSel(r.net, lines);
    showSelection();
    announce(T('curved'));
    return;
  }
  const net = design.net, ends = lines.map((r) => { const e = net.edges[r.i]; return [net.nodes[e.a], net.nodes[e.b]]; });
  const next = N.curveLines(net, shape, lines.map((r) => r.i), settings.sym, 0.08 * dir);
  if (next === net) {
    const mirror = settings.sym.mirror && lines.every((r) => N.onMirrorLine(net, r.i, settings.sym, shape));
    announce(T(mirror ? 'curveMirror' : 'curveNo'));
    return;
  }
  commit({ ...design, net: next });
  // The new curves stay selected, to bend further.
  const R = N.runs(next), picked = [];
  for (const [A, B] of ends) {
    const a = N.nodeAt(next, A, 1e-7), b = N.nodeAt(next, B, 1e-7);
    const run = R.list.find((r) => isCurve(r) && ((r.nodes[0] === a && r.nodes.at(-1) === b) || (r.nodes[0] === b && r.nodes.at(-1) === a)));
    if (run) picked.push({ kind: 'line', i: run.edges[0] });
  }
  keepSel(next, picked);
  showSelection();
  announce(T('curved'));
}
function holeSel() {
  const net = design.net, pieces = resolved().filter((r) => r.kind === 'piece');
  if (!pieces.length) return;
  const on = !N.holeFaces(net, shape).has(pieces[0].i);
  let next = net;
  for (const r of pieces) next = N.setHole(next, shape, r.i, on, settings.sym);
  commit({ ...design, net: next });
  announce(T(on ? 'holeMade' : 'glassMade'));
}
// A piece filled as the Fill settings say: a number of pieces, a size, or
// the fewest pieces that each come out flat.
const fillPiece = (net, fi) => (settings.fill.by === 'flat' ? fillFlat(net, fi)
  : settings.fill.by === 'count' ? N.fillFace(net, shape, fi, settings.size, settings.sym, settings.fill.count)
    : N.fillFace(net, shape, fi, settings.size, settings.sym));
// Flat glass can't follow a curved shape: a big piece on a curve stands off
// it, and gaps open between it and its neighbours. This splits piece fi (and
// its copies) into the fewest pieces that are each flat within "Flat within".
function fillFlat(net, fi) {
  const F = N.faces(net, shape), f = F[fi];
  if (!f) return net;
  const tol = settings.glass.fit, here = new Set([fi]);
  const c = N.insidePoint(net, shape, fi);
  for (const g of N.transforms(settings.sym)) { const j = N.faceAt(net, shape, g.f(c)); if (j >= 0) here.add(j); }
  // The glass is worked out for the whole lamp at once, so a split can
  // bend its neighbours too: every piece counts, except others that weren't
  // flat to start with.
  const before = computeMesh({ ...design, net }, settings, shape).faces.map((g) => g.dev > tol);
  const worst = (out) => {
    const mesh = computeMesh({ ...design, net: out }, settings, shape), G = N.faces(out, shape);
    let d = 0;
    G.forEach((g, k) => {
      const was = N.faceAt(net, shape, N.insidePoint(out, shape, k));
      if (here.has(was) || !before[was]) d = Math.max(d, mesh.faces[k].dev);
    });
    return d;
  };
  if (worst(net) <= tol) return net;
  let last = net;
  for (const k of [2, 3, 4, 5, 6, 8, 10, 12, 15, 18, 22, 27, 33, 40]) {
    const out = N.fillFace(net, shape, fi, settings.size, settings.sym, k);
    if (out === net) continue;
    last = out;
    if (worst(out) <= tol) return out;
  }
  return last;
}
// Every piece that isn't flat within "Flat within", split until it is.
function flattenAll() {
  if (!result) return;
  const devs = result.faces.map((f) => f.dev), F = N.faces(design.net, shape);
  const pts = F.map((_, i) => i).filter((i) => devs[i] > settings.glass.fit).map((i) => N.insidePoint(design.net, shape, i));
  if (!pts.length) { announce(T('allFlat')); return; }
  let net = design.net;
  for (const q of pts) {
    const fi = N.faceAt(net, shape, q);
    if (fi < 0) continue;
    // A copy already split: its piece here is one of the new, smaller ones.
    const area = N.faces(net, shape)[fi].area;
    if (area < F[N.faceAt(design.net, shape, q)].area - 1) continue;
    net = fillFlat(net, fi);
  }
  if (net === design.net) { announce(T('fillSmall')); return; }
  select([], true);
  commit({ ...design, net });
  announce(T('flattened'));
}
function fillSel() {
  const pieces = sel.filter((r) => r.kind === 'piece');
  let net = design.net;
  for (const r of pieces) {
    const fi = find(net, r);
    if (fi >= 0) net = fillPiece(net, fi);
  }
  if (net === design.net) { announce(T('fillSmall')); return; }
  select([], true);
  commit({ ...design, net });
  announce(T('filled'));
}
function fillAt(hit) {
  const fi = hit ? N.faceAt(design.net, shape, hit) : -1;
  if (fi < 0) return;
  const net = fillPiece(design.net, fi);
  if (net === design.net) { announce(T('fillSmall')); return; }
  commit({ ...design, net });
  announce(T('filled'));
}
// Selected curves become straight lines (their points go).
function straightenSel() {
  const net = design.net, R = resolved().filter((r) => r.kind === 'line');
  const inner = R.map((r) => runOf(net, r.i)).filter(isCurve).flatMap((run) => run.nodes.slice(1, -1));
  if (!inner.length) return;
  const next = N.dissolveNodes(net, shape, inner, settings.sym);
  if (next === net) { announce(T('blocked')); return; }
  select([], true);
  commit({ ...design, net: next });
  announce(T('straightened'));
}
function relaxSel() {
  const net = design.net, R = resolved(), at = N.runs(net).at, ids = nodesOf(net, R).filter((i) => at[i] < 0);
  if (!ids.length) return;
  const next = N.relax(net, shape, ids, settings.sym);
  commit({ ...design, net: next });
  keepSel(next, R);
  showSelection();
  announce(T('relaxed'));
}
function deleteSel() {
  const net = design.net, R = resolved();
  if (!R.length) return;
  const F = N.faces(net, shape);
  // Lines, and every line round a selected piece (it joins its neighbours).
  const lines = new Set();
  for (const r of R) {
    if (r.kind === 'line') runOf(net, r.i).edges.forEach((k) => lines.add(k));
    if (r.kind === 'piece') F[r.i].he.forEach((h2) => lines.add(h2 >> 1));
  }
  const nodes = R.filter((r) => r.kind === 'node').map((r) => net.nodes[r.i]);
  let next = lines.size ? N.removeLines(net, shape, [...lines], settings.sym) : net;
  // A node goes and the pieces round it stay: its lines join up, or it
  // joins its nearest neighbour.
  const ids = nodes.map((q) => N.nodeAt(next, q, 1e-7)).filter((i) => i >= 0);
  if (ids.length) next = N.dissolveNodes(next, shape, ids, settings.sym);
  select([], true);
  if (next === net) { announce(T('deleteNo')); return; }
  commit({ ...design, net: next });
  announce(T('sel.deleted'));
}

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
  const q = tangentToShape({ th, t }, u, v);
  return [q.th, q.t];
}

// Draw works like a vector pen: a click puts down a corner, a click and
// drag puts down a smooth node and pulls its handles out (the line bends
// through it), and clicking the first node closes the outline. Each node is
// {th, t, h}: h is its forward handle in mm on the shade's tangent plane.
let drawPts = [];
let drawHover = null;
let pen = null;
const drawStep = () => Math.max(2, settings.size * 0.05);
// The points of the line from a to b: a cubic through their handles, in
// short straight steps, or just the two ends.
function penSegment(a, b, last) {
  if (!a.h && !b.h) return (last ? [a, b] : [a]).map((q) => (q.p ? { th: q.th, t: q.t, p: q.p } : { th: q.th, t: q.t }));
  const m = N.metric(shape, a), [, B] = m.seg(a, b);
  const ha = a.h || [0, 0], hb = b.h || [0, 0];
  const c1 = ha, c2 = [B[0] - hb[0], B[1] - hb[1]];
  const at = (s) => { const r = 1 - s; return [3 * r * r * s * c1[0] + 3 * r * s * s * c2[0] + s * s * s * B[0], 3 * r * r * s * c1[1] + 3 * r * s * s * c2[1] + s * s * s * B[1]]; };
  // Its length along the curve (not round its handles, which is longer and
  // gave steps too short to move).
  let len = 0;
  for (let k = 1, p = [0, 0]; k <= 32; k++) { const q = at(k / 32); len += Math.hypot(q[0] - p[0], q[1] - p[1]); p = q; }
  const n = Math.min(64, Math.max(2, Math.floor(len / drawStep())));
  const out = [];
  for (let k = 0; k < (last ? n + 1 : n); k++) {
    const [x, y] = at(k / n);
    const q = k === 0 ? a : k === n ? b : { ...tangentToShape(a, x, y), cv: 1 };
    out.push({ th: q.th, t: Math.min(1, Math.max(0, q.t)), ...(q.p ? { p: q.p } : {}), ...(q.cv ? { cv: 1 } : {}) });
  }
  return out;
}
function drawPath(pts, closed) {
  if (pts.length < 2) return pts.map((q) => ({ th: q.th, t: q.t }));
  const out = [];
  const n = closed ? pts.length : pts.length - 1;
  for (let k = 0; k < n; k++) out.push(...penSegment(pts[k], pts[(k + 1) % pts.length], !closed && k === n - 1));
  return out;
}
const handleEnd = (q, sgn) => tangentToShape(q, sgn * q.h[0], sgn * q.h[1]);
function drawOverlays() {
  const out = nodeOverlays();
  if (drawPts.length) {
    const pts = drawHover && !pen?.moved ? [...drawPts, drawHover] : drawPts;
    if (pts.length >= 2) {
      const path = drawPath(pts, false);
      out.push({ pts: path.map(seen), open: true });
      // Its copies, dashed, so symmetry shows while drawing.
      N.transforms(settings.sym).slice(1).forEach((g) => out.push({ pts: path.map((q) => surf(g.f(q))), open: true, dash: true }));
    }
    drawPts.forEach((q, k) => {
      out.push({ dot: seen(q), active: k === 0 && drawPts.length >= 2 });
      if (q.h && k >= drawPts.length - 2) {
        const a = handleEnd(q, -1), b = handleEnd(q, 1);
        // A handle snapped along a line or a curve: that tangent shows.
        if (q.tan) {
          const l = 3 * Math.hypot(q.h[0], q.h[1]);
          out.push({ pts: Array.from({ length: 17 }, (_, j) => surf(tangentToShape(q, ((j - 8) / 8) * l * q.tan[0], ((j - 8) / 8) * l * q.tan[1]))), open: true, dash: true, thin: true });
        }
        out.push({ pts: [surf(a), seen(q), surf(b)], open: true, dash: true }, { node: surf(a) }, { node: surf(b) });
      }
    });
  }
  if (!pen?.moved) out.push(...snapGuides(drawHover), ...snapMark(drawHover));
  return out;
}
function drawOverlay() {
  if (settings.tool === 'draw') view.setOverlays(drawOverlays());
  const n = drawPts.length;
  for (const b of [drawFinish, penFinish]) b.disabled = n < 2;
  for (const b of [drawBack, penBack]) b.disabled = !n;
  for (const b of [drawCancel, penCancel]) b.disabled = !n;
  penBar.hidden = settings.tool !== 'draw' || !n;
}
// The point under the pointer. With the magnet on: on a node if one is
// close on screen; else on a line under the pointer, at the point of it
// that's under the pointer (worked out on screen, along the line as it
// shows: worked out on the shade, a click at the top opening or on a slant
// could land well along the line); else, with mirror symmetry, on a mirror
// line close by (so a shape drawn across one comes out whole); else in line
// with the last point put down, round the lamp or straight up it. With the
// magnet off, or Ctrl held, just where the pointer is. Either way a point
// just off the lamp lands on its edge or rim.
// The point keeps where it shows (`p`) and what it snapped to (`snap`).
function drawSnap(x, y, free = false) {
  const net = design.net, magnet = settings.magnet && !free;
  const pick = magnet ? pickAt(x, y, false) : null;
  if (pick?.kind === 'node') return { ...pos(net.nodes[pick.i]), p: nodePos(pick.i), snap: 'node', node: pick.i };
  if (pick?.kind === 'line') {
    const e = net.edges[pick.i], pa = nodePos(e.a), pb = nodePos(e.b), A = view.toClient(pa), B = view.toClient(pb);
    const ux = B[0] - A[0], uy = B[1] - A[1], l2 = ux * ux + uy * uy || 1;
    const fs = Math.max(0, Math.min(1, ((x - A[0]) * ux + (y - A[1]) * uy) / l2));
    // That far along on screen, in perspective: how far along in 3D.
    let lo = 0, hi = 1;
    for (let k = 0; k < 20; k++) {
      const m = (lo + hi) / 2, c = view.toClient(add(mul(pa, 1 - m), mul(pb, m)));
      if (((c[0] - A[0]) * ux + (c[1] - A[1]) * uy) / l2 < fs) lo = m; else hi = m;
    }
    const f = (lo + hi) / 2;
    const NA = net.nodes[e.a], NB = net.nodes[e.b];
    return { th: wrap(NA.th + N.wpi(NB.th - NA.th) * f), t: NA.t + (NB.t - NA.t) * f, p: add(mul(pa, 1 - f), mul(pb, f)), snap: 'line', edge: pick.i };
  }
  const hit = view.pickNear(x, y);
  if (!hit || !magnet) return hit;
  if (settings.sym.mirror) {
    const R = Math.max(1, shape.radius(hit.th, hit.t)), tol = (10 * mmPerPx(hit)) / R;
    const th = N.snapMirror(hit.th, settings.sym, tol);
    if (th !== hit.th) return { ...hit, th, snap: 'mirror' };
  }
  // In line with the last point (or the first, to close a shape square).
  const refs = settings.tool === 'cut' ? [cutStart] : [drawPts[drawPts.length - 1], drawPts[0]];
  const at = view.toClient(surf(hit)), off = (q) => { const c = view.toClient(surf(q)); return Math.hypot(c[0] - at[0], c[1] - at[1]); };
  let row = null, col = null;
  for (const r of refs) {
    if (!r) continue;
    const dr = off({ th: hit.th, t: r.t }), dc = off({ th: r.th, t: hit.t });
    if (dr < 8 && (!row || dr < row.d) && Math.abs(r.t - hit.t) > 1e-6) row = { d: dr, t: r.t };
    if (dc < 8 && (!col || dc < col.d) && Math.abs(N.wpi(r.th - hit.th)) > 1e-6) col = { d: dc, th: r.th };
  }
  if (!row && !col) return hit;
  return { th: col ? col.th : hit.th, t: row ? row.t : hit.t, snap: 'guide', row: !!row, col: !!col };
}
// Where a drawn point shows: on the line or node it snapped to, as drawn
// (the glass can stand a little off the shade), else on the shade.
const seen = (q) => q.p || surf(q);
// Guides for a snapped point: the mirror line, or the row and column it
// lines up on, near it.
function snapGuides(q) {
  if (!q) return [];
  if (q.snap === 'mirror') return [mirrorOverlay(q)];
  const out = [];
  if (q.row) out.push({ pts: Array.from({ length: 33 }, (_, k) => surf({ th: q.th + ((k - 16) / 16) * 0.8, t: q.t })), open: true, dash: true, thin: true });
  if (q.col) out.push({ pts: Array.from({ length: 25 }, (_, k) => surf({ th: q.th, t: k / 24 })), open: true, dash: true, thin: true });
  return out;
}
// The marker for where a click will land, shaped by what it snapped to.
const snapMark = (q) => (q ? [{ snap: seen(q), kind: q.snap || 'free' }] : []);
// Directions a pen node's handles can snap to, as handle vectors (see
// tangentToShape): along the lines at the node or on the line it's on
// (tangent to them), and round the lamp and straight up it.
function handleDirs(q) {
  const net = design.net, f = shape.frame(q.th, q.t);
  const gth = dot(shape.dth(q.th, q.t), f.e1) || 1, gt = dot(shape.dt(q.th, q.t), f.e2) || 1;
  const vec = (o) => { const v = [N.wpi(o.th - q.th) * gth, (o.t - q.t) * gt], l = Math.hypot(v[0], v[1]); return l > 1e-9 ? [v[0] / l, v[1] / l] : null; };
  const out = [[1, 0], [0, 1]];
  if (q.snap === 'node') {
    const vs = net.edges.filter((e) => e.a === q.node || e.b === q.node).map((e) => vec(net.nodes[e.a === q.node ? e.b : e.a])).filter(Boolean);
    out.push(...vs);
    // Through a curve: the tangent of the curve, between its two lines.
    if (vs.length === 2) { const d = [vs[0][0] - vs[1][0], vs[0][1] - vs[1][1]], l = Math.hypot(d[0], d[1]); if (l > 1e-9) out.push([d[0] / l, d[1] / l]); }
  } else if (q.snap === 'line') {
    const e = net.edges[q.edge], v = vec(net.nodes[e.b]) || vec(net.nodes[e.a]);
    if (v) out.push(v);
  }
  return out;
}
// A handle close to one of those directions (either way along it) snaps to it.
function snapHandle(h, dirs) {
  const l = Math.hypot(h[0], h[1]);
  if (l < 1e-9) return null;
  let best = null, bc = Math.cos((8 * Math.PI) / 180);
  for (const d of dirs) {
    const c = (h[0] * d[0] + h[1] * d[1]) / l;
    if (Math.abs(c) > bc) { bc = Math.abs(c); best = c > 0 ? d : [-d[0], -d[1]]; }
  }
  return best;
}
// A mirror line (when a point snapped to one), faint, so the snap shows.
const mirrorOverlay = (q) => ({ pts: Array.from({ length: 25 }, (_, k) => surf({ th: q.th, t: k / 24 })), open: true, dash: true });
const nearFirst = (q) => {
  if (drawPts.length < 2) return false;
  const [x0, y0] = view.toClient(surf(drawPts[0])), [x1, y1] = view.toClient(surf(q));
  return Math.hypot(x1 - x0, y1 - y0) < 14;
};
// Closing needs a piece with some area: three nodes, or two with a bend.
const canClose = () => drawPts.length >= 3 || (drawPts.length === 2 && drawPts.some((q) => q.h));
function addDrawPoint(hit) {
  if (nearFirst(hit)) {
    if (canClose()) finishDraw(true);
    return false;
  }
  if (drawPts.length >= 60) return false;
  const last = drawPts[drawPts.length - 1];
  // A second click on the same spot (as in a double-click) adds nothing.
  if (last) {
    const [x0, y0] = view.toClient(surf(last)), [x1, y1] = view.toClient(surf(hit));
    if (Math.hypot(x1 - x0, y1 - y0) < 6) return false;
  }
  drawPts.push({ th: hit.th, t: hit.t, h: null, p: hit.p, snap: hit.snap, node: hit.node, edge: hit.edge });
  announce(T('draw.count', { n: drawPts.length }));
  drawOverlay();
  return true;
}
// Pen pointer: down puts the node, a drag pulls its handles out.
function penDown(e) {
  const at = drawSnap(e.clientX, e.clientY, e.ctrlKey || e.metaKey);
  if (!at) return;
  if (nearFirst(at)) {
    pen = { closing: true, x: e.clientX, y: e.clientY, moved: false };
    return;
  }
  if (!addDrawPoint(at)) return;
  pen = { x: e.clientX, y: e.clientY, moved: false };
}
function penMove(e) {
  if (Math.hypot(e.clientX - pen.x, e.clientY - pen.y) < 4 && !pen.moved) return;
  pen.moved = true;
  const q = pen.closing ? drawPts[0] : drawPts[drawPts.length - 1];
  const to = view.pickNear(e.clientX, e.clientY, 400);
  if (!to) return;
  const [u, v] = N.metric(shape, q)(to);
  const f = shape.frame(q.th, q.t);
  // Metric mm to tangent-plane mm (the same up to the slant of the side).
  const gth = dot(shape.dth(q.th, q.t), f.e1) || 1, gt = dot(shape.dt(q.th, q.t), f.e2) || 1;
  const R = Math.max(1, shape.radius(q.th, q.t));
  let h = [(u / R) * gth, (v / shape.L) * gt];
  // The magnet: a handle close to tangent to a line it starts on (or round
  // the lamp, or straight up it) snaps to it, so curves meet lines smoothly.
  const d = settings.magnet && !e.ctrlKey && !e.metaKey ? snapHandle(h, handleDirs(q)) : null;
  if (d) { const l = Math.hypot(h[0], h[1]); h = [d[0] * l, d[1] * l]; }
  q.tan = d;
  // Closing on the first node pulls its back handle: the line comes in smooth.
  q.h = pen.closing ? [-h[0], -h[1]] : h;
  drawOverlay();
}
function penUp() {
  const p = pen;
  pen = null;
  if (p.closing) { if (canClose()) finishDraw(true); return; }
  if (p.moved) announce(T('draw.smooth'));
  drawOverlay();
}
function finishDraw(closed = false) {
  if (closed ? !canClose() : drawPts.length < 2) return;
  const sym = settings.sym;
  // A stretch along a mirror line goes on it, so it and its copy are one line.
  const pts = N.alongMirrors(drawPath(drawPts, closed).map((q) => ({ th: q.th, t: q.t, ...(q.cv ? { cv: 1 } : {}) })), shape, sym);
  if (closed && pts.length > 2) {
    const a = pts[0], b = pts[pts.length - 1];
    if (Math.abs(N.wpi(a.th - b.th)) < 1e-9 && Math.abs(a.t - b.t) < 1e-9) pts.pop();
  }
  // Nodes went down exactly where they were put (on a node when the pointer
  // was on one), so little snapping: 1.5 mm, enough that no line comes out
  // too short to cut, more at an open line's ends to land on the line
  // clicked. Snapping more pulls a curve onto lines it passes near.
  const endSnap = Math.min(4, 5 * mmPerPx(pts[0])), attract = Math.min(4, 0.06 * settings.size);
  const net = N.mendMirrorSlivers(closed
    ? N.stampOutline(design.net, shape, ccw(pts), { sym, hole: settings.hole, snap: 1.5, attract, minArea: minArea() })
    : N.addLines(design.net, shape, pts, { sym, snap: 1.5, endSnap, attract, minArea: minArea() }), shape, sym);
  drawPts = [];
  drawHover = null;
  pen = null;
  drawOverlay();
  if (net.edges.length === design.net.edges.length && N.faces(net, shape).length === N.faces(design.net, shape).length) {
    announce(T('draw.loose'));
    return;
  }
  commit({ ...design, net });
  announce(T(closed ? 'draw.closed' : 'draw.done'));
}
function drawBackStep() {
  if (!drawPts.length) return;
  drawPts.pop();
  announce(T('draw.count', { n: drawPts.length }));
  drawOverlay();
}
function cancelDraw(quiet = false) {
  pen = null;
  if (!drawPts.length) return;
  drawPts = [];
  drawHover = null;
  drawOverlay();
  if (!quiet) announce(T('draw.cancelled'));
}

// Cut: two clicks, a straight line between them splits the pieces it
// crosses. The ends snap to nodes and lines, like the pen's.
let cutStart = null, cutHover = null;
function cutOverlays() {
  const out = nodeOverlays();
  const a = cutStart, b = cutHover;
  if (a) out.push({ dot: seen(a), active: true });
  if (a && b) {
    const path = cutPath(a, b);
    out.push({ pts: [seen(a), ...path.slice(1, -1).map(surf), seen(b)], open: true });
    N.transforms(settings.sym).slice(1).forEach((g) => out.push({ pts: path.map((q) => surf(g.f(q))), open: true, dash: true }));
  }
  out.push(...snapGuides(b), ...snapMark(b));
  return out;
}
// The cut, as short steps so it shows on the curved shade.
function cutPath(a, b) {
  const n = 16, dth = N.wpi(b.th - a.th);
  return Array.from({ length: n + 1 }, (_, k) => ({ th: wrap(a.th + (dth * k) / n), t: a.t + ((b.t - a.t) * k) / n }));
}
function cutAt(q) {
  if (!q) return;
  if (!cutStart) { cutStart = q; announce(T('cut.start')); view.setOverlays(cutOverlays()); return; }
  const a = cutStart;
  cutStart = null;
  const endSnap = Math.min(4, 5 * mmPerPx(a));
  const net = N.addLines(design.net, shape, [a, q].map((r) => ({ th: r.th, t: r.t })), { sym: settings.sym, snap: 1.5, endSnap, minArea: minArea() });
  view.setOverlays(cutOverlays());
  if (N.faces(net, shape).length === N.faces(design.net, shape).length && net.edges.length === design.net.edges.length) { announce(T('cut.none')); return; }
  commit({ ...design, net });
  announce(T('cut.done'));
}

// Dragging a node, a line or a piece (or everything selected, when it's
// part of the selection): its nodes follow the pointer as far as they can
// without lines crossing or pieces getting too thin, and stop there.
let drag = null;
function startDrag(e, pick) {
  // A node on the lamp's edge, or pushed out off the shade, may have no
  // shade right under the pointer: the nearest point of it then.
  const hit = view.pickNear(e.clientX, e.clientY, 60);
  if (!hit) return false;
  const net = design.net, R = resolved();
  const inSel = R.some((r) => r.kind === pick.kind && r.i === pick.i);
  const list = inSel && R.length > 1 ? R : [pick];
  if (!inSel || R.length <= 1) keepSel(net, list);
  const ids = nodesOf(net, list);
  drag = { base: design, ids, start: ids.map((i) => net.nodes[i]), from: hit, list, x: e.clientX, y: e.clientY, moved: false, blocked: false };
  // A curve on its own bends where it's grabbed, its ends held, as in a
  // vector drawing app.
  if (list.length === 1 && list[0].kind === 'line') {
    const run = runOf(net, list[0].i);
    if (isCurve(run)) {
      const fit = N.fitRun(net, shape, run);
      let best = Infinity, u = 0.5;
      run.edges.forEach((k, j) => {
        const a = view.toClient(nodePos(run.nodes[j])), b = view.toClient(nodePos(run.nodes[j + 1]));
        const ux = b[0] - a[0], uy = b[1] - a[1], l2 = ux * ux + uy * uy || 1;
        const f = Math.max(0, Math.min(1, ((e.clientX - a[0]) * ux + (e.clientY - a[1]) * uy) / l2));
        const d = Math.hypot(a[0] + ux * f - e.clientX, a[1] + uy * f - e.clientY);
        if (d < best) { best = d; u = fit.u[j] + (fit.u[j + 1] - fit.u[j]) * f; }
      });
      drag.bend = { run, fit, u };
    }
  }
  showSelection();
  return true;
}
// The place round a rim (its th) nearest a client position on screen,
// within a quarter turn of th0 (so it never jumps to the far side).
function rimNear(rim, th0, x, y) {
  let best = th0, bd = Infinity;
  const at = (th) => { const p = shape.point(th, rim), c = view.toClient(p); return Math.hypot(c[0] - x, c[1] - y); };
  for (let k = -90; k <= 90; k++) {
    const th = th0 + (k / 90) * (Math.PI / 2), d = at(th);
    if (d < bd) { bd = d; best = th; }
  }
  // Closer, between the neighbouring steps.
  let lo = best - Math.PI / 180, hi = best + Math.PI / 180;
  for (let k = 0; k < 20; k++) {
    const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3;
    if (at(a) < at(b)) hi = b; else lo = a;
  }
  return wrap((lo + hi) / 2);
}
// Dragging a handle of the selected curve.
function startHandleDrag(e, h) {
  const hit = view.pickNear(e.clientX, e.clientY, 60);
  if (!hit) return false;
  drag = { base: design, ids: [], start: [], from: hit, list: resolved(), x: e.clientX, y: e.clientY, moved: false, blocked: false, handle: h };
  return true;
}
// Pointer moves come faster than a step can be worked out on a big lamp:
// only the latest is taken, once a frame.
let dragFrame = 0;
function moveDrag(e) {
  drag.next = { clientX: e.clientX, clientY: e.clientY };
  if (!dragFrame) dragFrame = requestAnimationFrame(() => {
    dragFrame = 0;
    if (drag?.next) { const n = drag.next; drag.next = null; moveDragNow(n); }
  });
}
function moveDragNow(e) {
  if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
  drag.moved = true;
  const hit = view.pickNear(e.clientX, e.clientY, 400);
  if (!hit) return;
  let dth = N.wpi(hit.th - drag.from.th), dt = hit.t - drag.from.t;
  const base = drag.base.net;
  // Nodes on one rim slide along it to the point of the rim nearest the
  // pointer on screen: the shade under the pointer, at an opening, can be
  // the inside of the far wall.
  const rim = drag.ids.length && drag.ids.every((i) => base.nodes[i].rim === base.nodes[drag.ids[0]].rim) ? base.nodes[drag.ids[0]].rim : -1;
  if (rim >= 0 && !drag.bend && !drag.handle) {
    const s = drag.start[0], th = rimNear(rim, s.th, e.clientX, e.clientY);
    const th0 = drag.rimFrom ?? (drag.rimFrom = rimNear(rim, s.th, drag.x, drag.y));
    dth = N.wpi(th - th0);
    dt = 0;
  }
  let r;
  if (drag.bend || drag.handle) {
    const { run, fit } = drag.bend || drag.handle, d = [dth * fit.R, dt * fit.L];
    let C;
    if (drag.bend) C = N.bendAt(fit.C, drag.bend.u, d);
    else { C = fit.C.map((p) => p.slice()); C[drag.handle.end] = [fit.C[drag.handle.end][0] + d[0], fit.C[drag.handle.end][1] + d[1]]; }
    const targets = N.runTargets(base, run, fit, C);
    r = moveTo(design.net, targets);
    if (r.f < 1) r = fromBase(r, () => moveTo(base, targets));
  } else {
    r = moveNodes(design.net, drag.ids, drag.start, dth, dt, null, base);
    if (r.f < 1) r = fromBase(r, () => moveNodes(base, drag.ids, drag.start, dth, dt, null, base));
  }
  if (r.f > 0) design = { ...design, net: r.net };
  const blocked = r.f < 1;
  if (blocked !== drag.blocked) { drag.blocked = blocked; if (blocked) announce(T('blocked')); }
  keepSel(design.net, drag.list);
  showSelection();
  requestCompute();
}
// A node held up where it stands may still get there straight from where
// the drag started: the way from where it stopped can run through a place
// it can't go (round a corner it slid along). Then that, so it never sticks.
function fromBase(r, again) {
  const b = again();
  return b.f >= 1 || (r.f <= 0 && b.f > 0) ? b : r;
}
function endDrag() {
  const d = drag;
  drag = null;
  cancelAnimationFrame(dragFrame);
  dragFrame = 0;
  // A step still waiting is taken, so the drop lands where the pointer let go.
  if (d.next) { drag = d; moveDragNow(d.next); drag = null; }
  // A slowed update still waiting: now, in full.
  if (computeTimer) { clearTimeout(computeTimer); computeTimer = 0; requestCompute(); }
  if (!d.moved || design === d.base) return;
  const next = design;
  design = d.base;
  commit(next, d.base);
  announce(selText());
}
function cancelDrag() {
  if (!drag) return;
  cancelAnimationFrame(dragFrame);
  dragFrame = 0;
  design = drag.base;
  keepSel(design.net, drag.list);
  drag = null;
  showSelection();
  if (computeTimer) { clearTimeout(computeTimer); computeTimer = 0; }
  requestCompute();
}
// A piece from the list to check: selected, and the lamp turned so it
// faces you. On a phone the options sheet closes to show it.
function showPiece(p) {
  pieceOfFace(p.face);
  if (!result || result.net !== design.net) return;
  const { c, n } = p.frame || {};
  if (c && n && !view.facing(c, n)) view.turnTo(n);
  if (narrow.matches) optSheet.close();
}
function pieceOfFace(fi) {
  const F = result?.faces[fi];
  if (!F || result.net !== design.net) return;
  if (settings.tool !== 'select') setTool('select');
  select([refOf(design.net, 'piece', F.nf)]);
}

const pointers = new Map();
let orbit = null;
// A selection box: nodes inside it (seen from here) are selected.
let band = null;
function endBand() {
  const b = band;
  band = null;
  view.setBand(null);
  const net = design.net, Nn = normals();
  const [x0, x1] = [Math.min(b.x0, b.x1), Math.max(b.x0, b.x1)], [y0, y1] = [Math.min(b.y0, b.y1), Math.max(b.y0, b.y1)];
  if (x1 - x0 < 4 && y1 - y0 < 4) {
    // Just a click off everything: nothing selected (unless adding).
    if (!b.add) { select([], true); announce(T('sel.none')); }
    return;
  }
  const inside = [], inner = N.runs(net).at;
  net.nodes.forEach((_, i) => {
    if (inner[i] >= 0) return;
    const p = nodePos(i);
    if (!view.facing(p, Nn[i])) return;
    const [x, y] = view.toClient(p);
    if (x >= x0 && x <= x1 && y >= y0 && y <= y1) inside.push({ kind: 'node', i });
  });
  const R = b.add ? resolved() : [];
  const have = new Set(R.filter((r) => r.kind === 'node').map((r) => r.i));
  keepSel(net, [...R, ...inside.filter((r) => !have.has(r.i))]);
  showSelection();
  announce(selText());
}
canvas.addEventListener('pointerdown', (e) => {
  canvas.focus({ preventScroll: true });
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size >= 2) {
    cancelStroke();
    cancelDrag();
    // A second finger turns the view instead: the pen's last node stays, as
    // a corner.
    if (pen) { if (drawPts.length && !pen.closing) drawPts[drawPts.length - 1].h = null; pen = null; drawOverlay(); }
    const [a, b] = [...pointers.values()];
    orbit = { pinch: true, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
    return;
  }
  const selecting = settings.tool === 'select' && e.pointerType !== 'touch';
  // Middle-drag pans, as in a CAD program; right-drag turns.
  if (e.button === 1) {
    orbit = { x: e.clientX, y: e.clientY, moved: 0, pan: true };
    return;
  }
  if (e.button === 2 || e.altKey || (e.shiftKey && !selecting)) {
    orbit = { x: e.clientX, y: e.clientY, moved: 0 };
    return;
  }
  if (e.button !== 0) return;
  const hit = view.pickClient(e.clientX, e.clientY);
  const tool = settings.tool;
  if (tool === 'select') {
    // A handle of the selected curve first: it sits off the lines.
    const hd = handleAt(e.clientX, e.clientY);
    if (hd && startHandleDrag(e, hd)) return;
    const pick = canon(design.net, pickAt(e.clientX, e.clientY, e.pointerType === 'touch'));
    const add = e.ctrlKey || e.metaKey || e.shiftKey || multiMode;
    // Off everything with a mouse, or with Shift: a box selects the nodes
    // in it, as in a vector drawing app. A touch off the lamp turns it.
    if ((!pick || (e.shiftKey && pick.kind === 'piece')) && e.pointerType !== 'touch') {
      band = { x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY, add };
      return;
    }
    if (pick && add) { toggle(pick); return; }
    if (pick && startDrag(e, pick)) return;
    select([], true);
    orbit = { x: e.clientX, y: e.clientY, moved: 0 };
    return;
  }
  // The pen never turns the view on its own: right-drag, Shift-drag or two
  // fingers do.
  if (tool === 'draw') { penDown(e); return; }
  if (tool === 'cut') { cutAt(drawSnap(e.clientX, e.clientY, e.ctrlKey || e.metaKey)); return; }
  if (tool === 'fill') {
    orbit = { x: e.clientX, y: e.clientY, moved: 0, tap: hit };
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
    if (orbit.pan) view.pan(e.clientX - orbit.x, e.clientY - orbit.y);
    else view.orbit((e.clientX - orbit.x) * 0.008, (e.clientY - orbit.y) * 0.008);
    orbit.moved += Math.abs(e.clientX - orbit.x) + Math.abs(e.clientY - orbit.y);
    orbit.x = e.clientX; orbit.y = e.clientY;
    view.setOverlays(restOverlays());
  } else if (band) {
    band.x1 = e.clientX; band.y1 = e.clientY;
    view.setBand(band);
  } else if (pen) {
    penMove(e);
  } else if (drag) {
    moveDrag(e);
  } else if (stroke) {
    const hit = view.pickClient(e.clientX, e.clientY);
    if (hit) extendStroke(hit);
  } else if (e.pointerType !== 'touch') {
    const hit = view.pickClient(e.clientX, e.clientY);
    if (settings.tool === 'cut') {
      cutHover = drawSnap(e.clientX, e.clientY, e.ctrlKey || e.metaKey);
      view.setOverlays(cutOverlays());
    } else if (settings.tool === 'draw') {
      drawHover = drawSnap(e.clientX, e.clientY, e.ctrlKey || e.metaKey);
      drawOverlay();
    } else if (settings.tool !== 'select') view.setOverlays(previewAt(hit));
  }
});
const pointerEnd = (e) => {
  pointers.delete(e.pointerId);
  if (stroke) endStroke();
  if (pen) penUp();
  if (band) endBand();
  if (drag) {
    const moved = drag.moved;
    endDrag();
    if (!moved) announce(selText());
  }
  if (orbit && !orbit.pinch && orbit.moved < 4 && orbit.tap && settings.tool === 'fill') fillAt(orbit.tap);
  if (!pointers.size) orbit = null;
};
canvas.addEventListener('pointerup', pointerEnd);
canvas.addEventListener('pointercancel', (e) => { cancelStroke(); cancelDrag(); pen = null; band = null; view.setBand(null); pointerEnd(e); });
canvas.addEventListener('pointerleave', (e) => {
  if (e.pointerType === 'touch' || stroke || drag || pen) return;
  if (settings.tool === 'draw') { drawHover = null; drawOverlay(); } else if (settings.tool === 'cut') { cutHover = null; view.setOverlays(cutOverlays()); } else view.setOverlays(restOverlays());
});
canvas.addEventListener('dblclick', () => { if (settings.tool === 'draw') finishDraw(); });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
// No autoscroll or paste on a middle click: it pans.
canvas.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
canvas.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
canvas.addEventListener('wheel', (e) => { e.preventDefault(); view.zoom(Math.exp(e.deltaY * 0.0015)); }, { passive: false });

const centreOverlay = () => {
  if (settings.tool === 'select') showSelection();
  else if (settings.tool === 'cut') { cutHover = view.pickCentre(); view.setOverlays(cutOverlays()); }
  else if (settings.tool === 'draw') { drawHover = view.pickCentre(); drawOverlay(); } else view.setOverlays(previewAt(view.pickCentre()));
};
canvas.addEventListener('focus', () => { if (!pointers.size) { view.setFocusMark(true); centreOverlay(); } });
canvas.addEventListener('blur', () => { view.setFocusMark(false); view.setOverlays(restOverlays()); });

// Enter and Space use the tool at the centre mark of the view.
function useAtCentre(key, add = false) {
  const hit = view.pickCentre();
  const [cx, cy] = view.centreClient();
  if (settings.tool === 'select') {
    const pick = pickAt(cx, cy);
    if (pick && (add || multiMode)) toggle(pick);
    else select(pick ? [refOf(design.net, pick.kind, pick.i)] : []);
    return;
  }
  if (settings.tool === 'cut') { cutAt(drawSnap(cx, cy)); return; }
  if (settings.tool === 'draw') {
    if (key === 'Enter' && drawPts.length >= 2) finishDraw();
    else { const at = drawSnap(cx, cy); if (at) addDrawPoint(at); }
    return;
  }
  if (settings.tool === 'fill') { fillAt(hit); return; }
  if (hit) { startStroke(hit); endStroke(); }
}

const sizeKey = (k, v, lo, hi, step) => Math.min(hi, Math.max(lo, v + (k === ']' ? step : -step)));

// Every shortcut, wherever the focus is (except in a field or a dialog).
document.addEventListener('keydown', (e) => {
  if (e.altKey || e.defaultPrevented) return;
  if (e.target.closest?.('input, select, textarea, dialog')) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (e.ctrlKey || e.metaKey) {
    if (k === 'z' && !e.shiftKey) undo();
    else if (k === 's' && !e.shiftKey) saveLocal();
    else if (k === 'o' && !e.shiftKey) openDesignFile();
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
  const R = settings.tool === 'select' ? resolved() : [];
  const has = (kind) => R.some((r) => r.kind === kind);
  if (arrows[e.key] && R.length && !onButton) {
    moveSel([...arrows[e.key], e.shiftKey ? 10 : 2]);
  } else if (arrows[e.key] && onCanvas) {
    const [x, y] = arrows[e.key];
    view.orbit(x * 0.15, y * 0.12);
    centreOverlay();
  } else if ((e.key === 'Enter' || e.key === ' ') && onCanvas) {
    useAtCentre(e.key);
  } else if (e.key === 'Escape') {
    if (settings.tool === 'draw' && drawPts.length) cancelDraw();
    else if (settings.tool === 'cut' && cutStart) { cutStart = null; view.setOverlays(cutOverlays()); announce(T('cut.cancelled')); }
    else if (R.length) { select([], true); announce(T('sel.none')); } else return;
  } else if ((e.key === 'Delete' || e.key === 'Backspace') && !onButton) {
    if (settings.tool === 'draw' && drawPts.length) drawBackStep(); else if (R.length) deleteSel(); else return;
  } else if ((e.key === 'PageUp' || e.key === 'PageDown') && R.length && !onButton) {
    pushSel(e.key === 'PageUp' ? 1 : -1, e.shiftKey);
  } else if (onButton && (e.key === 'Enter' || e.key === ' ')) {
    return;
  } else if (TOOLS.some((n) => TOOL_KEYS[n] === k) && !e.shiftKey) {
    setTool(TOOLS.find((n) => TOOL_KEYS[n] === k));
    announce(T('toolNow', { tool: T(`tool.${settings.tool}`) }));
  } else if (k === 'h' && !e.shiftKey) {
    if (has('piece')) holeSel(); else setHole(!settings.hole);
  } else if (k === 'j' && (has('piece') || has('node'))) {
    mergeSel();
  } else if (k === 'n' && has('line')) {
    splitSel();
  } else if (k === 'u' && has('line')) {
    curveSel(e.shiftKey ? -1 : 1);
  } else if (k === 'r' && R.length) {
    relaxSel();
  } else if (/^[3-9]$/.test(k)) {
    settings.stamp.sides = +k;
    if (settings.tool !== 'stamp') setTool('stamp');
    refreshFields();
    save();
    announce(T('sidesNow', { n: k }));
    centreOverlay();
  } else if ((k === '[' || k === ']') && settings.tool === 'sculpt') {
    settings.sculpt.radius = sizeKey(k, settings.sculpt.radius, 10, 400, 10);
    refreshFields(); save();
    announce(T('sculpt.radiusNow', { v: settings.sculpt.radius }));
    centreOverlay();
  } else if ((k === '[' || k === ']') && settings.tool === 'paint') {
    const i = COLOURS.indexOf(settings.paint.colour) + (k === ']' ? 1 : -1);
    setColour(COLOURS[(i + COLOURS.length) % COLOURS.length]);
  } else if ((k === '[' || k === ']') && settings.tool === 'erase') {
    settings.erase.radius = sizeKey(k, settings.erase.radius, 2, 100, 2);
    refreshFields(); save();
    announce(T('eraseNow', { v: settings.erase.radius }));
    centreOverlay();
  } else if ((k === '[' || k === ']') && settings.tool === 'fill') {
    if (settings.fill.by === 'count') {
      settings.fill.count = sizeKey(k, settings.fill.count, 2, 40, 1);
      announce(T('countNow', { v: settings.fill.count }));
    } else {
      settings.size = sizeKey(k, settings.size, 10, 300, 5);
      announce(T('sizeNow', { v: settings.size }));
    }
    refreshFields(); save();
    centreOverlay();
  } else if (k === 'x' && settings.tool === 'sculpt') {
    settings.sculpt.mode = SCULPT_MODES[(SCULPT_MODES.indexOf(settings.sculpt.mode) + 1) % SCULPT_MODES.length];
    refreshFields(); save();
    announce(T(`sculpt.${settings.sculpt.mode}`));
  } else if (k === '[' || k === ']') {
    settings.stamp.width = sizeKey(k, settings.stamp.width, 8, 400, 5);
    refreshFields();
    save();
    announce(T('widthNow', { v: settings.stamp.width }));
    centreOverlay();
  } else if (k === 'r') {
    settings.stamp.turn = ((settings.stamp.turn + (e.shiftKey ? -15 : 15) + 540) % 360) - 180;
    refreshFields();
    save();
    announce(T('turnNow', { v: settings.stamp.turn }));
    centreOverlay();
  } else if (k === 'Home') {
    view.resetPan();
    announce(T('viewCentred'));
  } else if (k === '+' || k === '=') {
    view.zoom(0.85);
  } else if (k === '-' || k === '_') {
    view.zoom(1 / 0.85);
  } else if (k === 'g') {
    settings.solid = !settings.solid;
    refreshFields(); save(); showMesh();
  } else if (k === 'o') {
    settings.ghost = !settings.ghost;
    refreshFields(); save(); view.setGhost(settings.ghost);
    announce(T(settings.ghost ? 'ghostOn' : 'ghostOff'));
  } else if (k === 'l' && e.shiftKey && has('line')) {
    straightenSel();
  } else if (k === 'l') {
    settings.labels = !settings.labels;
    refreshFields(); save(); showLabels();
  } else if (k === 'q') {
    settings.magnet = !settings.magnet;
    refreshFields(); save();
    announce(T(settings.magnet ? 'magnetOn' : 'magnetOff'));
  } else if (k === 'm') {
    settings.sym.mirror = !settings.sym.mirror;
    refreshFields(); save(); showSelection();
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
