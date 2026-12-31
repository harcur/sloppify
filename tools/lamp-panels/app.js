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
import { PRESETS, buildShape, cleanProfile, regularPolygon, TAU, wrap, dot, sub, add, mul, norm, dist } from './shape.js';
import * as E from './edit.js';
import * as N from './net.js';
import { createView } from './view.js';
import { createProfileEditor } from './profile.js';
import { piecesSVG, buildPattern, seamFit } from './pattern.js';
import { sheetSVG, coverSVG } from './sheet.js';
import { crossSection, cutSVG, nearestLine, pointOn } from './cut.js';
import { encodeHandoff } from '../../shared/handoff.js';
import { computeMesh, drift } from './compute.js';
import { netFromDesign } from './convert.js';
import { buildJig, segmentsOf, partsOf, stl, JIG_DEFAULTS } from './jig.js';
import { pinchStart, pinchMove } from './touch.js';
import { SNAPS, SNAP_DEFAULTS, cleanSnap, axesOf, axisCrossings, nearestOn } from './snap.js';
import { PALETTE, isColour, setTint, carryTints, cleanTints, compactTints, tintFaces, HOLD, cleanHold } from './tint.js';
import { cleanCover, cleanPhoto, COVER_TEXT, COVER_PICTURES, toFile, fromFile, fileName } from './file.js';
import { fillGaps, coverage } from './panelize.js';
import { readSvg, sizeLines, paperAt, layLines, copyMaps, turned, MAX_POINTS } from './place.js';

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

// The parts of the Export panel.
const EXPORT_PARTS = ['glass', 'pattern', 'holder'];
const TOOLS = ['select', 'draw', 'pencil', 'svg', 'stamp', 'fill', 'open', 'paint', 'hold', 'sculpt', 'erase', 'look'];
// The stages of a design, left to right: shape the lamp, draw its lines on
// it, make panels of them, then print. Each has only the tools for its job.
const STAGES = ['sculpt', 'draw', 'panels', 'export'];
const STAGE_TOOLS = {
  sculpt: ['sculpt'],
  draw: ['select', 'draw', 'pencil', 'svg', 'stamp', 'fill', 'open', 'erase'],
  // (Looking over how the pieces fit, and nudging them: no more.)
  panels: ['select'],
  // (Nothing that changes the lines: they're done by now.)
  export: ['look', 'paint', 'hold'],
};
// Pieces painted for the holder.
const HOLD_BLUE = '#2f6fe0';
const COLOURS = PALETTE.map(([id]) => id);
// The piece holder whole, or a slice of it: 1/2, 1/3, ... of a turn.
const COPIES = ['one', 'pair', 'all'];
const GAP_KINDS = ['rows', 'columns', 'organic'];
const SCULPT_MODES = ['raise', 'lower', 'smooth'];
const DEFAULTS = {
  tool: 'sculpt', stage: 'sculpt', size: 45, labels: false, fit: true, solid: true, ghost: true, magnet: true, snap: { ...SNAP_DEFAULTS },
  sym: { n: 6, mirror: true },
  stamp: { sides: 6, width: 60, turn: 0, follow: true },
  hole: false,
  sculpt: { mode: 'raise', radius: 60, strength: 4 },
  erase: { radius: 6, by: 'lines' },
  svg: { copies: 'one' },
  pencil: { smooth: 4 },
  paint: { colour: 'amber' },
  render: { on: true, tape: 5.6 },
  open: {},
  jig: { ...JIG_DEFAULTS, span: 0, show: false },
  cover: cleanCover(),
  fill: { by: 'count', count: 6, kind: 'rows' },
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
    // (An SVG being placed isn't kept, so nor is its tool.)
    tool: o.tool === 'svg' ? 'select' : TOOLS.includes(o.tool) ? o.tool : DEFAULTS.tool,
    stage: STAGES.includes(o.stage) ? o.stage : DEFAULTS.stage,
    size: num(o.size, 10, 300, DEFAULTS.size),
    labels: o.labels === true,
    fit: typeof o.fit === 'boolean' ? o.fit : DEFAULTS.fit,
    solid: typeof o.solid === 'boolean' ? o.solid : DEFAULTS.solid,
    ghost: typeof o.ghost === 'boolean' ? o.ghost : DEFAULTS.ghost,
    magnet: typeof o.magnet === 'boolean' ? o.magnet : DEFAULTS.magnet,
    snap: cleanSnap(o.snap),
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
    erase: { radius: num((o.erase || {}).radius, 2, 100, DEFAULTS.erase.radius), by: (o.erase || {}).by === 'nodes' ? 'nodes' : 'lines' },
    svg: { copies: COPIES.includes((o.svg || {}).copies) ? o.svg.copies : DEFAULTS.svg.copies },
    pencil: { smooth: Math.round(num((o.pencil || {}).smooth, 1, 10, DEFAULTS.pencil.smooth)) },
    paint: { colour: isColour((o.paint || {}).colour) ? o.paint.colour : DEFAULTS.paint.colour },
    render: {
      on: typeof (o.render || {}).on === 'boolean' ? o.render.on : DEFAULTS.render.on,
      tape: tapeOf(o.render || {}, g),
    },
    part: EXPORT_PARTS.includes(o.part) ? o.part : 'pattern',
    // Which sections of the settings are open.
    open: Object.fromEntries(Object.entries(o.open && typeof o.open === 'object' ? o.open : {}).filter(([k, v]) => /^[a-z]{1,20}$/.test(k) && typeof v === 'boolean')),
    jig: {
      width: num((o.jig || {}).width, 2, 30, DEFAULTS.jig.width),
      wall: num((o.jig || {}).wall, 0.8, 10, DEFAULTS.jig.wall),
      depth: num((o.jig || {}).depth, 2, 60, DEFAULTS.jig.depth),
      clear: num((o.jig || {}).clear, 0, 40, DEFAULTS.jig.clear),
      gap: num((o.jig || {}).gap, 0, 20, DEFAULTS.jig.gap),
      tol: num((o.jig || {}).tol, 0, 2, DEFAULTS.jig.tol),
      ridge: typeof (o.jig || {}).ridge === 'boolean' ? o.jig.ridge : DEFAULTS.jig.ridge,
      span: Math.round(num((o.jig || {}).span, 0, 24, DEFAULTS.jig.span)),
      show: (o.jig || {}).show === true,
    },
    cover: cleanCover(o.cover),
    fill: {
      by: ['count', 'size', 'flat'].includes((o.fill || {}).by) ? o.fill.by : DEFAULTS.fill.by,
      count: Math.round(num((o.fill || {}).count, 2, 40, DEFAULTS.fill.count)),
      kind: GAP_KINDS.includes((o.fill || {}).kind) ? o.fill.kind : DEFAULTS.fill.kind,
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

// A first visit starts from scratch: a plain dome to shape and draw on.
function freshDesign() {
  return { shape: cleanProfile(PRESETS.dome), net: blankNet(), tints: [] };
}
// No lines but the rims: a lamp to draw on.
function blankNet(sym = settings.sym) {
  const k = 2 * Math.max(1, sym.n | 0), n = k * Math.max(1, Math.round(24 / k)), nodes = [], edges = [];
  for (const rim of [0, 1]) {
    for (let i = 0; i < n; i++) nodes.push({ th: (i * 2 * Math.PI) / n, t: rim, rim });
    for (let i = 0; i < n; i++) edges.push({ a: rim * n + i, b: rim * n + ((i + 1) % n) });
  }
  return { nodes, edges, holes: [] };
}
// A saved design: lead lines, or (saved before there were lead lines)
// stamped panels and orbs, turned into lines once.
function loadDesign(src) {
  if (!src || typeof src !== 'object') return null;
  const shapeDef = cleanProfile(src.shape);
  const net = N.cleanNet(src.net);
  // Curves saved as runs of short lines (before curves were lines of their
  // own) become curves, and lines cut off from the rest (left by those
  // older versions) are joined up; since, lines drawn apart are kept apart.
  // Slivers along mirror lines (a line and its copy just apart) close up, a
  // copy that strayed from the rest goes back, spare
  // rim nodes go, and a node only some copies have is added to the rest.
  if (net) {
    const sh = buildShape(shapeDef), sym = editOpts().sym, base = net.curves === 1 ? net : N.mend(N.legacyCurves(net, sh), sh, sym);
    return { shape: shapeDef, net: N.matchNodes(N.tidyRims(N.alignCopies(N.mendMirrorSlivers(base, sh, sym), sh, sym)), sh, sym), tints: cleanTints(src.tints), hold: cleanHold(src.hold) };
  }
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
  store.set('design', { shape: design.shape, net: N.compactNet(design.net), tints: compactTints(design.tints), hold: compactTints(design.hold) });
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
  pencil: '<path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/>',
  smooth: '<path d="M3 17c4-10 14-10 18 0"/><path d="M5 9h14" stroke-dasharray="2 2"/><circle cx="12" cy="9.5" r="1.6"/>',
  corner: '<path d="M4 18L12 6l8 12"/><circle cx="12" cy="6" r="1.6"/>',
  draw: '<path d="M4 19L9 6l6 8 5-9"/><path d="M4 19h.01M9 6h.01M15 14h.01M20 5h.01" stroke-width="4" stroke-linecap="round"/>',
  svg: '<path d="M5 3h9l5 5v13H5z"/><path d="M14 3v5h5"/><path d="M8 17c1-6 7-6 8 0"/>',
  flip: '<path d="M12 3v18" stroke-dasharray="3 2"/><path d="M9 7v10H3zM15 7v10h6z"/>',
  erase: '<path d="M9 20h11M4 15l8-9 7 6-7 8H8z"/>',
  paint: '<path d="M5 11l7-7 7 7-7 7z"/><path d="M5 11h14"/><path d="M20 15c0 0 2 2.6 2 3.8a2 2 0 0 1-4 0c0-1.2 2-3.8 2-3.8z"/>',
  hold: '<path d="M6 4l6-2 6 2v7H6z"/><path d="M3 8v12h18V8"/><path d="M8 20v-5M16 20v-5"/>',
  fill: '<path d="M3 3h18v18H3z"/><path d="M3 12h9l4-9M12 12l4 9M12 12l9-2" stroke-dasharray="2 2"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  undo: '<path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3"/>',
  magnet: '<path d="M5 3h4v9a3 3 0 0 0 6 0V3h4v9a7 7 0 0 1-14 0z"/><path d="M5 7h4M15 7h4"/>',
  redo: '<path d="M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3"/>',
  look: '<path d="M4 12a8 3.5 0 1 0 8-3.5"/><path d="M15 5l-3 3.5 3 3.5"/>',
  home: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/><circle cx="12" cy="12" r="2.5"/>',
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
  open: '<path d="M12 3l8 6-3 11H7L4 9z" stroke-dasharray="3 2.2"/><path d="M9.5 10.5l5 5M14.5 10.5l-5 5"/>',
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
const TOOL_KEYS = { select: 'v', draw: 'd', pencil: 'w', svg: 'i', stamp: 's', fill: 'f', open: 'h', paint: 'p', hold: 't', sculpt: 'b', erase: 'e', look: 'v' };
const toolBtns = TOOLS.map((k) => toolBtn(k, T(`cap.${k}`), T(`tool.${k}`), TOOL_KEYS[k], {
  'data-tool': k, 'aria-pressed': String(settings.tool === k), onclick: () => toolClick(k),
}));
const undoBtn = toolBtn('undo', T('cap.undo'), T('undoTitle'), 'Control+Z', { onclick: () => undo() });
const redoBtn = toolBtn('redo', T('cap.redo'), T('redoTitle'), 'Control+Y', { onclick: () => redo() });
const magnetBtn = toolBtn('magnet', T('cap.magnet'), T('magnetTitle'), 'Q', { onclick: () => toggleMagnet() });
magnetBtn.refresh = () => magnetBtn.setAttribute('aria-pressed', String(settings.magnet));
const moreBtn = toolBtn('more', T('cap.more'), T('moreTitle'), '', { class: 'lp-tool lp-mob', 'aria-haspopup': 'dialog', onclick: () => optSheet.open() });
const toolbar = h('div', { class: 'lp-tools', role: 'toolbar', 'aria-label': T('tools') }, toolBtns, magnetBtn, undoBtn, redoBtn, moreBtn);
const optSheet = optionsSheet({ title: T('options'), sourcePath: SOURCE_PATH, returnFocus: moreBtn });
document.body.append(optSheet.sheet);

// The selection's own toolbar, over the view. Each button says which
// kinds of selection it works on.
const ctxInfo = h('span', { class: 'lp-ctx-info' });
const CTX = [
  ['merge', 'merge', ['node'], () => mergeSel(), 'J'],
  ['split', 'split', ['line'], () => splitSel(), 'N'],
  ['curve', 'curve', ['line'], () => curveSel(1), 'U'],
  ['straight', 'straight', ['line'], () => straightenSel(), 'Shift+L'],
  ['smooth', 'smooth', ['node'], () => nodeKindSel(false), 'Shift+S'],
  ['corner', 'corner', ['node'], () => nodeKindSel(true), 'Shift+C'],
  ['relax', 'relax', ['node', 'line'], () => relaxSel(), 'R'],
  ['in', 'in', ['node', 'line'], () => pushSel(-1), 'PageDown'],
  ['out', 'out', ['node', 'line'], () => pushSel(1), 'PageUp'],
].map(([k, n, kinds, fn, keys]) => { const b = ctxBtn(n, T(`ctxcap.${k}`), T(`ctx.${k}`), keys, fn); b.kinds = kinds; b.key = k; return b; });
const ctxMulti = ctxBtn('multi', T('ctxcap.multi'), T('ctx.multi'), 'Control+Click', () => { multiMode = !multiMode; showSelection(); announce(T(multiMode ? 'multiOn' : 'multiOff')); });
const ctxDelete = ctxBtn('trash', T('ctxcap.delete'), T('ctx.delete'), 'Delete', () => deleteSel());
// In Panels only small adjustments; a piece there just shows how it fits.
const ADJUST = ['relax', 'in', 'out'];
const ctxBar = h('div', { class: 'lp-ctx', role: 'toolbar', 'aria-label': T('ctx.label'), hidden: true },
  ctxInfo, CTX, ctxMulti, ctxDelete,
  ctxBtn('done', T('ctxcap.done'), T('ctx.done'), 'Escape', () => { multiMode = false; select([]); canvas.focus(); }));

// What the current tool does, and its settings.
const fields = [];
const keep = (el) => { fields.push(el); return el; };
keep(magnetBtn);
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
// And one while a drawing from a file is being placed.
const svgBar = h('div', { class: 'lp-pen', role: 'toolbar', 'aria-label': T('svg.bar'), hidden: true },
  h('span', { class: 'lp-pen-info' }, T('svg.barInfo')),
  ctxBtn('done', T('ctxcap.place'), T('svg.place'), 'Enter', () => placeSvg()),
  ctxBtn('flip', T('ctxcap.flip'), T('svg.flipKey'), 'X', () => flipSvg()),
  ctxBtn('trash', T('ctxcap.cancel'), T('svg.cancel'), 'Escape', () => cancelSvg()));
const svgInput = h('input', { type: 'file', accept: '.svg,image/svg+xml', hidden: true, tabindex: '-1', 'aria-hidden': 'true', class: 'lp-svg-file' });
svgInput.addEventListener('change', async () => {
  const f = svgInput.files[0];
  svgInput.value = '';
  if (f) openSvg(f.size < 10e6 ? await f.text() : '', f.name);
});
document.body.append(svgInput);
// What a tool does: folded away under its settings, open where it has none.
const toolHelp = (k) => h('details', { class: 'lp-tool-help' }, h('summary', {}, T('howItWorks')), h('p', { class: 'lp-help' }, T(`help.${k}`)));
// The magnet (Q), on or off, and while it's on, what it snaps to.
const MAGNET_TOOLS = ['draw', 'pencil'];
function setMagnet(on) {
  settings.magnet = on;
  save(); refreshFields();
  view.setOverlays(restOverlays());
}
const magnetField = () => {
  const main = checkField(T('magnet'), () => settings.magnet, setMagnet);
  const each = SNAPS.map((k) => checkField(T(`snap.${k}`), () => settings.snap[k], (v) => { settings.snap[k] = v; setMagnet(true); }));
  const list = h('fieldset', { class: 'lp-snaps' }, h('legend', {}, T('snap.to')), each);
  const el = h('div', {}, main, list);
  el.refresh = () => { main.refresh(); each.forEach((f) => f.refresh()); list.hidden = !settings.magnet; };
  el.refresh();
  return keep(el);
};
const makesField = () => keep(segField(T('makes'), [[false, T('makes.glass')], [true, T('makes.hole')]], () => settings.hole, (v) => setHole(v)));
// The SVG tool (see openSvg).
let drawing = null; // the last file's lines
let place = null; // { th, t, size, turn, flip } while it's being placed
let laid = null; // the lines at that place, worked out once
// What gaps are filled with.
const gapKindField = () => segField(T('gaps.kind'), GAP_KINDS.map((k) => [k, T(`layout.${k}`)]), () => settings.fill.kind, (v) => { settings.fill.kind = v; save(); refreshFields(); });
// The holder's painted pieces: start from what's held, or clear them.
const holdStartBtn = () => { const b = btn(T('hold.start'), holdStart); b.refresh = () => { b.hidden = !!design.hold?.length; }; return b; };
const holdClearBtn = () => { const b = btn(T('hold.clear'), () => setHold([])); b.refresh = () => { b.hidden = !design.hold?.length; }; return b; };
const toolOpts = {
  look: h('div', {}, toolHelp('look')),
  select: h('div', {}, toolHelp('select')),
  open: h('div', {}, toolHelp('open')),
  pencil: h('div', {}, toolHelp('pencil'),
    keep(sliderField(T('pencil.smooth'), () => settings.pencil.smooth, (v) => { settings.pencil.smooth = v; save(); }, { min: 1, max: 10, step: 1 })),
    magnetField()),
  svg: h('div', {}, toolHelp('svg'),
    h('div', { class: 'lp-buttons' }, btn(T('svg.choose'), () => svgInput.click())),
    keep(sliderField(T('svg.size'), () => (place ? Math.round(place.size) : 100), (v) => { if (place) { place.size = v; svgChanged(); } }, { min: 5, max: 1000 })),
    keep(sliderField(T('turnBy'), () => (place ? Math.round(place.turn) : 0), (v) => { if (place) { place.turn = v; svgChanged(); } }, { min: -180, max: 180 })),
    keep(checkField(T('svg.flip'), () => !!place?.flip, (v) => { if (place) { place.flip = v; svgChanged(); } })),
    keep(segField(T('svg.copies'), COPIES.map((k) => [k, T(`svg.${k}`)]), () => settings.svg.copies, (v) => { settings.svg.copies = v; save(); svgChanged(); }))),
  draw: h('div', {}, toolHelp('draw'),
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
    keep(gapKindField()),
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
  hold: h('div', {}, toolHelp('hold'),
    h('div', { class: 'lp-buttons' }, keep(holdStartBtn()), keep(holdClearBtn()))),
  erase: h('div', {},
    toolHelp('erase'),
    keep(segField(T('eraseBy'), [['lines', T('eraseBy.lines')], ['nodes', T('eraseBy.nodes')]], () => settings.erase.by, (v) => { settings.erase.by = v; save(); })),
    keep(sliderField(T('eraseSize'), () => settings.erase.radius, (v) => { settings.erase.radius = v; save(); }, { min: 2, max: 100, step: 1 }))),
};
const toolTitle = h('h2', { class: 'lp-h2 lp-tool-title' });
const toolPanel = h('section', { class: 'lp-tool-opts', 'aria-labelledby': 'lp-tool-title' }, toolTitle, Object.values(toolOpts));
toolTitle.id = 'lp-tool-title';

// Moves to a stage: its tools show (the one in use, if it has it, or its
// first), and the view with it: the bare shape to sculpt and draw on,
// the finished pieces to export.
function setStage(k) {
  if (!STAGES.includes(k)) return;
  const was = settings.stage;
  settings.stage = k;
  N.setFree(k === 'draw');
  const list = STAGE_TOOLS[k];
  toolBtns.forEach((b) => { b.hidden = !list.includes(b.dataset.tool); });
  magnetBtn.hidden = !MAGNET_TOOLS.some((n) => list.includes(n));
  for (const b of [...stageBtns, ...boxBtns]) if (b.dataset.stage) b.setAttribute('aria-pressed', String(b.dataset.stage === k));
  canvas.dataset.stage = k;
  document.body.dataset.stage = k;
  if (!list.includes(settings.tool)) setTool(list[0]);
  else { showBare(); save(); }
  if (was !== k) {
    const i = tabs.findIndex(([n]) => n === k);
    if (currentTab !== i && (narrow.matches || !panelOpen || STAGES.includes(tabs[currentTab][0]))) showTab(i);
    updateRender();
    announce(T('stageNow', { stage: T(`tab.${k}`) }));
  }
}

function setTool(k) {
  if (popTool && popTool !== k) closePop();
  if (k !== 'draw') cancelDraw(true);
  if (k === 'hold') showPart('holder');
  if (k !== 'svg') { place = null; svgBar.hidden = true; }
  if (k !== 'select') { sel = []; multiMode = false; ctxBar.hidden = true; }
  const marks = (settings.tool === 'hold') !== (k === 'hold');
  settings.tool = k;
  if (marks) showMesh();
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
  pickTool(k);
}
// The SVG tool needs a drawing: it asks for a file first.
function pickTool(k) {
  if (k !== 'svg') setTool(k); else if (drawing) startPlacing(); else svgInput.click();
}
toolBtns.forEach((b) => {
  const k = b.dataset.tool;
  let timer = 0;
  const cancel = () => { clearTimeout(timer); timer = 0; };
  b.addEventListener('pointerdown', (e) => {
    if (!hasPop() || e.button !== 0) return;
    held = null;
    timer = setTimeout(() => { timer = 0; if (k === 'svg' && !place) return; held = 'opened'; setTool(k); openPop(k); navigator.vibrate?.(10); }, 450);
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
  const shapeDef = cleanProfile(PRESETS.dome);
  commit({ shape: shapeDef, net: blankNet(), tints: [] });
  setStage('sculpt');
  setName('');
  settings.cover = cleanCover({ author: settings.cover.author });
  setPhoto(null);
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
const sculptTab = h('div', {},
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
  h('div', { class: 'lp-buttons lp-start-over' }, btn(T('startOver'), () => startOver())),
);
const looseNote = h('p', { class: 'lp-help' });
const looseBtn = btn(T('loose.trim'), () => trimLoose());
const looseRow = h('div', { class: 'lp-loose', hidden: true }, looseNote, h('div', { class: 'lp-buttons' }, looseBtn));
const drawTab = h('div', {},
  section('svg', T('svg'), true,
    h('p', { class: 'lp-help' }, T('svg.about')),
    h('div', { class: 'lp-buttons' }, btn(T('svg.choose'), () => svgInput.click()))),
  section('symmetry', T('symmetry'), true,
    h('div', { class: 'lp-row' },
      keep(numberField(T('repeat'), () => settings.sym.n, (v) => { settings.sym.n = Math.round(v); save(); symChanged(); }, { min: 1, max: 24 }))),
    keep(checkField(T('mirror'), () => settings.sym.mirror, (v) => { settings.sym.mirror = v; save(); symChanged(); })),
    about('symmetryHelp')),
  h('div', { class: 'lp-buttons lp-start-over' }, btn(T('clearLines'), () => clearLines())),
);
const symChanged = () => { jigNote.refresh(); if (settings.jig.show) updateRender(); view.setOverlays(restOverlays()); };
// Panels: what the lines close off is glass, the rest stays open until
// it's filled.
// How the pieces fit: seams marked by how far they are from the gap asked
// for, and the worst of them listed.
const fitList = h('ul', { class: 'lp-checks' });
const fitLegend = h('ul', { class: 'lp-legend' }, ['ok', 'some', 'wide'].map((k) => h('li', { class: `lp-fit-${k}` }, T(`fit.${k}`))));
const gapNote = h('p', { class: 'lp-help' });
const gapBtn = btn(T('gaps.fill'), () => fillAllGaps(), 'btn btn-primary');
const gapSection = section('gaps', T('gaps'), true,
  gapNote,
  keep(numberField(T('size'), () => settings.size, (v) => { settings.size = v; save(); refreshFields(); }, { min: 10, max: 300 })),
  keep(gapKindField()),
  h('div', { class: 'lp-buttons' }, gapBtn),
  about('gaps.help'));
const panelsTab = h('div', {},
  section('fit', T('fitTitle'), true,
    keep(checkField(T('fit.show'), () => settings.fit, (v) => { settings.fit = v; save(); showMesh(); refreshFields(); })),
    fitLegend, fitList,
    about('fit.help')),
  gapSection,
  section('check', T('check'), true, h('p', { class: 'lp-help' }, T('checkHelp')), looseRow, checks),
  section('flat', T('flat'), false,
    keep(numberField(T('fit'), () => settings.glass.fit, (v) => { settings.glass.fit = v; recomputeSetting(); }, { min: 0, max: 5, step: 0.5 })),
    h('div', { class: 'lp-buttons' },
      btn(T('flattenAll'), () => flattenAll()),
      btn(T('relaxAll'), () => { commit({ ...design, net: N.relax(design.net, shape, null, settings.sym) }); announce(T('relaxed')); })),
    about('fitHelp', 'flattenHelp')),
  section('show', T('show'), false,
    keep(checkField(T('solid'), () => settings.solid, (v) => { settings.solid = v; save(); showMesh(); })),
    keep(checkField(T('ghost'), () => settings.ghost, (v) => { settings.ghost = v; save(); view.setGhost(v); })),
    keep(checkField(T('labels'), () => settings.labels, (v) => { settings.labels = v; save(); showLabels(); }))),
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
const jigSet = (k) => (v) => { settings.jig[k] = v; save(); jigCache = null; ridgeNote.show(null); updateRender(); jigNote.refresh(); cutSoon(); };
// Whole, or some of the lamp's repeats (segments) in a row: the pieces of
// those segments, every edge held, so a turn of one segment fits the
// holder to the next ones (tack, turn the lamp, tack again).
const jigSpan = () => { const n = settings.sym.n, k = settings.jig.span; return k > 0 && k < n ? k : 0; };
const jigNote = h('p', { class: 'lp-help' });
// Shown once the holder is made, if a held piece has too little draft to
// lift straight out (under 10°).
const jigWarn = h('p', { class: 'lp-help', role: 'status', hidden: true });
jigNote.refresh = () => {
  const k = jigSpan(), n = settings.sym.n, painted = paintedFaces();
  if (painted.size) {
    const parts = partsOf(result.faces, painted);
    jigNote.textContent = [T('jig.holdsPainted', { n: painted.size }), ...(parts > 1 ? [T('jig.parts', { n: parts })] : [])].join(' ');
  } else jigNote.textContent = k ? T('jig.holds', { k, n }) : T('jig.holdsAll', { n });
};
jigNote.refresh();
// How many segments, for a holder with no pieces painted.
const spanField = numberField(T('jig.span'), () => settings.jig.span, (v) => jigSet('span')(Math.round(v)), { min: 0, max: 24, step: 1 }, T('jig.spanHelp'));
// How the ridges came out, where the gap leaves too little room for them.
const ridgeNote = h('p', { class: 'lp-help', role: 'status', hidden: true });
ridgeNote.show = (r) => {
  const say = settings.jig.ridge && r ? ['none', 'step', 'tight'].filter((k) => r[k] > 0).map((k) => T(`jig.ridge${k[0].toUpperCase()}${k.slice(1)}`, { n: r[k], of: r.lines })) : [];
  ridgeNote.textContent = say.join(' ');
  ridgeNote.hidden = !say.length;
};
// What most prints need, then the measures of the ribs, folded away.
const jigFields = h('div', {},
  keep(checkField(T('jig.show'), () => settings.jig.show, jigSet('show'))),
  keep(Object.assign(h('div', {}, spanField), { refresh() { spanField.refresh(); this.hidden = !!design.hold?.length; } })),
  jigNote,
  h('div', { class: 'lp-buttons' }, btn(T('jig.paint'), () => { optSheet.close(); pickTool('hold'); canvas.focus(); }), keep(holdClearBtn())),
  keep(numberField(T('jig.tol'), () => settings.jig.tol, jigSet('tol'), { min: 0, max: 2, step: 0.05 }, T('jig.tolHelp'))),
  ridgeNote,
  jigWarn,
  h('div', { class: 'lp-buttons' }, btn(T('jig.download'), downloadJig, 'btn btn-primary')),
);
const jigMore = section('jigmore', T('jig.more'), false,
  h('div', { class: 'lp-row' },
    keep(numberField(T('jig.width'), () => settings.jig.width, jigSet('width'), { min: 2, max: 30, step: 0.5 })),
    keep(numberField(T('jig.wall'), () => settings.jig.wall, jigSet('wall'), { min: 0.8, max: 10, step: 0.2 })),
    keep(numberField(T('jig.depth'), () => settings.jig.depth, jigSet('depth'), { min: 2, max: 60, step: 1 }, T('jig.depthHelp'))),
    keep(numberField(T('jig.clear'), () => settings.jig.clear, jigSet('clear'), { min: 0, max: 40, step: 0.5 }, T('jig.clearHelp'))),
    keep(numberField(T('jig.gap'), () => settings.jig.gap, jigSet('gap'), { min: 0, max: 20, step: 0.5 }, T('jig.gapHelp')))),
  keep(checkField(T('jig.ridge'), () => settings.jig.ridge, jigSet('ridge'))));
// The cover page: what it says, and its picture (the finished lamp, or a
// photo, kept apart from the settings as it's large).
let photo = saving ? cleanPhoto(store.get('cover-photo')) : null;
const COVER_PAGE = { width: 188, height: 221 };
const coverSet = (k, v) => { settings.cover[k] = v; save(); coverFields.refresh(); };
function coverText(k, input, help) {
  input.maxLength = COVER_TEXT[k];
  input.value = settings.cover[k];
  input.addEventListener('input', () => { settings.cover[k] = input.value; save(); coverSoon(); });
  const el = field(T(`cover.${k}`), input, help);
  el.refresh = () => { if (document.activeElement !== input) input.value = settings.cover[k]; };
  return el;
}
const titleInput = h('input', { type: 'text', autocomplete: 'off' }), timeInput = h('input', { type: 'text', autocomplete: 'off' });
const nowText = () => new Date().toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' });
const photoInput = h('input', { type: 'file', accept: 'image/*', hidden: true, tabindex: '-1', 'aria-hidden': 'true', class: 'lp-photo-file' });
photoInput.addEventListener('change', async () => {
  const f = photoInput.files[0];
  photoInput.value = '';
  if (!f) return;
  const got = await readPhoto(f);
  if (!got) { announce(T('cover.bad')); return; }
  setPhoto(got, 'cover.added');
});
// A photo as a JPEG of at most 1400 px a side: sharp enough for a page, and
// small enough to keep.
async function readPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const x = c.getContext('2d');
    x.fillStyle = '#fff';
    x.fillRect(0, 0, c.width, c.height);
    x.drawImage(img, 0, 0, c.width, c.height);
    return cleanPhoto({ src: c.toDataURL('image/jpeg', 0.82), w: c.width, h: c.height });
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
function setPhoto(p, said) {
  photo = p;
  if (p) settings.cover.picture = 'photo';
  let kept = true;
  if (saving) { if (p) kept = store.set('cover-photo', p) !== false; else store.remove('cover-photo'); }
  // (An older photo mustn't come back in its place.)
  if (!kept) store.remove('cover-photo');
  save();
  coverFields.refresh();
  if (said) announce(T(kept ? said : 'cover.full'));
}
const photoBtn = btn('', () => photoInput.click()), photoOff = btn(T('cover.remove'), () => { setPhoto(null, 'cover.removed'); photoBtn.focus(); });
const photoRow = h('div', {}, h('div', { class: 'lp-buttons' }, photoBtn, photoOff), h('p', { class: 'lp-help' }, T('cover.photoHelp')), photoInput);
const lampHelp = h('p', { class: 'lp-help' }, T('cover.lampHelp'));
const coverPreview = h('div', { class: 'lp-sheet lp-cover' });
const coverParts = [
  coverText('title', titleInput),
  coverText('author', h('input', { type: 'text', autocomplete: 'name' })),
  coverText('time', timeInput, T('cover.timeHelp')),
  coverText('description', h('textarea', { rows: 4 })),
  segField(T('cover.picture'), COVER_PICTURES.map((k) => [k, T(`cover.${k}`)]), () => settings.cover.picture, (v) => coverSet('picture', v)),
];
const coverBody = h('div', {}, coverParts, lampHelp, photoRow, coverPreview);
const coverOn = checkField(T('cover.on'), () => settings.cover.on, (v) => coverSet('on', v));
const coverFields = keep(h('div', {}, coverOn, coverBody));
coverFields.refresh = () => {
  coverOn.refresh();
  coverParts.forEach((p) => p.refresh());
  titleInput.placeholder = designName || T('svg.title');
  timeInput.placeholder = nowText();
  coverBody.hidden = !settings.cover.on;
  lampHelp.hidden = settings.cover.picture !== 'lamp';
  photoRow.hidden = settings.cover.picture !== 'photo';
  photoBtn.textContent = T(photo ? 'cover.change' : 'cover.choose');
  photoOff.hidden = !photo;
  coverSoon();
};
let coverTimer = 0;
function coverSoon() {
  clearTimeout(coverTimer);
  coverTimer = setTimeout(showCover, 250);
}
function showCover() {
  if (!settings.cover.on || settings.stage !== 'export' || !coverSec.open || !coverSec.offsetParent) return;
  const el = parseSvg(makeCover(700));
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', T('cover.preview'));
  coverPreview.replaceChildren(document.importNode(el, true));
}
// The cover as SVG; the lamp's picture size pixels wide.
const inkOf = document.createElement('canvas').getContext('2d');
function makeCover(size) {
  const c = settings.cover;
  let picture = c.picture === 'photo' ? photo : null;
  if (c.picture === 'lamp') {
    const shot = view.photo(size, Math.round(size * 0.8));
    if (shot) picture = { src: shot.toDataURL('image/jpeg', 0.9), w: shot.width, h: shot.height };
  }
  inkOf.font = '100px sans-serif';
  return coverSVG({
    title: c.title.trim() || designName || T('svg.title'), author: c.author.trim(), time: c.time.trim() || nowText(), description: c.description.trim(), picture,
  }, COVER_PAGE, (s, mm) => (inkOf.measureText(s).width / 100) * mm);
}
const coverSec = section('cover', T('cover'), false, coverFields);
coverSec.addEventListener('toggle', () => coverSoon());
// (The picture follows the lamp as it's turned.)
for (const e of ['pointerup', 'keyup']) canvas.addEventListener(e, () => { if (settings.cover.on && settings.cover.picture === 'lamp') coverSoon(); });
// The cross-section: which line (kept as a place on the lamp, so it stays
// put as the holder changes), how far along it, and how much shows.
const cutView = { line: 0, s: 0.5, at: null, width: 12 };
const CUT_ORDER = ['tight', 'step', 'full', 'none'];
const cutDrawing = h('div', { class: 'lp-sheet lp-cut' });
const cutWhere = h('p', { class: 'lp-cut-where', role: 'status' }), cutNumbers = h('dl', { class: 'lp-totals' }), cutNote = h('p', { class: 'lp-help', hidden: true });
const cutAlong = sliderField(T('cut.along'), () => Math.round(cutView.s * 100), (v) => { cutView.s = v / 100; cutView.at = null; showCut(); }, { min: 0, max: 100, unit: '%' });
const cutWidth = sliderField(T('cut.width'), () => cutView.width, (v) => { cutView.width = v; showCut(); }, { min: 4, max: 40, unit: 'mm' });
const cutBody = h('div', {},
  h('div', { class: 'lp-buttons' }, btn(T('cut.prev'), () => stepCut(-1)), btn(T('cut.next'), () => stepCut(1))),
  cutWhere, cutDrawing, cutNumbers, cutNote, cutAlong, cutWidth);
const cutSec = section('cut', T('cut'), false, cutBody, about('cut.help'));
cutSec.addEventListener('toggle', () => { showCut(); view.setOverlays(restOverlays()); });
const cutShown = () => settings.stage === 'export' && settings.part === 'holder' && cutSec.open && !!result;
let cutTimer = 0;
function cutSoon() {
  clearTimeout(cutTimer);
  if (cutShown()) cutTimer = setTimeout(showCut, 150);
}
// The holder's lines, those with the least room for a ridge first; and one
// of each kind, to step through (the lamp's repeats have the same ones):
// cutKinds has where each starts in the list, cutKind each line's.
let cutLinesOf = null, cutList = [], cutKinds = [], cutKind = [];
function cutLines() {
  const tris = jigTris();
  if (tris !== cutLinesOf) {
    cutLinesOf = tris;
    const rank = (l) => { const k = CUT_ORDER.indexOf(l.ridge); return k < 0 ? CUT_ORDER.length : k; };
    cutList = [...(tris?.lines || [])].sort((a, b) => rank(a) - rank(b));
    const seen = new Map(), shapeOf = (i) => (i == null ? '' : result.pattern.pieces[i].group);
    const long = (l) => Math.round(l.pts.slice(1).reduce((t, q, i) => t + Math.hypot(...q.map((x, k) => x - l.pts[i][k])), 0));
    cutKinds = [];
    cutKind = cutList.map((l, i) => {
      const key = `${[shapeOf(l.L), shapeOf(l.R)].sort()}/${l.ridge}/${long(l)}`;
      if (!seen.has(key)) { seen.set(key, cutKinds.length); cutKinds.push(i); }
      return seen.get(key);
    });
    if (cutView.at && cutList.length) { const m = nearestLine(cutList, cutView.at); cutView.line = m.line; cutView.s = m.s; } else { cutView.line = 0; cutView.s = cutList[0]?.mid ?? 0.5; }
  }
  return cutList;
}
function showCut() {
  clearTimeout(cutTimer);
  if (!cutShown()) return;
  const list = cutLines(), line = list[cutView.line];
  for (const el of [cutDrawing, cutNumbers, cutAlong, cutWidth, cutBody.firstChild]) el.hidden = !line;
  if (!line) { cutWhere.textContent = T('cut.empty'); cutNote.hidden = true; return; }
  cutView.at = pointOn(line, cutView.s).p;
  const pieces = result.pattern.pieces, name = (i) => (i == null ? null : pieces[i].label), a = name(line.L), b = name(line.R);
  const c = crossSection(jigTris(), line, cutView.s, pieces, settings.glass), mm = (v) => T('mm', { v: v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) });
  const el = parseSvg(cutSVG(c, pieces, cutView.width, { mm }));
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', T('cut.drawing'));
  cutDrawing.replaceChildren(document.importNode(el, true));
  const where = { i: cutKind[cutView.line] + 1, n: cutKinds.length, a: a ?? b, b };
  cutWhere.textContent = a != null && b != null ? T('cut.where', where) : T('cut.whereRim', where);
  const rows = c.ridge ? [[a, c.left], [b, c.right]].filter(([n]) => n != null).map(([n, m]) => [T('cut.to', { a: n }), m ? mm(m.d) : T('cut.noSide')]) : [];
  if (c.ridge) rows.push([T('cut.ridge'), T('cut.size', { w: fmt(c.ridge.width, 2), h: fmt(c.ridge.height, 2) })]);
  if (c.between) rows.push([T('cut.between'), mm(c.between.d)]);
  cutNumbers.replaceChildren(...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
  cutNote.hidden = !!c.ridge;
  cutNote.textContent = c.ridge ? '' : !c.under || c.under.d > 5 ? T('cut.away') : c.under.d < 0.03 ? T('cut.rests') : T('cut.clear', { v: fmt(c.under.d, 1) });
  cutAlong.refresh();
  view.setOverlays(restOverlays());
}
function stepCut(d) {
  const list = cutLines();
  if (!list.length) return;
  cutView.line = cutKinds[(cutKind[cutView.line] + d + cutKinds.length) % cutKinds.length];
  cutView.s = list[cutView.line].mid;
  showCut();
  const l = list[cutView.line], { n } = result.pattern.pieces[l.L ?? l.R].frame;
  view.turnTo(n);
}
// A click on the lamp near a line moves the cut there.
function cutHere(x, y) {
  const hit = cutShown() && view.pickClient(x, y);
  if (!hit) return;
  const m = nearestLine(cutLines(), shape.point(hit.th, hit.t));
  if (!m || m.d > 15) return;
  cutView.line = m.line; cutView.s = m.s;
  showCut();
}
// Where it is, on the lamp: a mark across the line.
function cutMark() {
  const l = cutShown() && cutLinesOf === jigCache ? cutList[cutView.line] : null;
  if (!l || !cutView.at) return [];
  const { p, dir } = pointOn(l, cutView.s), { n } = result.pattern.pieces[l.L ?? l.R].frame;
  const lift = (q, v) => q.map((x, k) => x + v * n[k]), t = settings.glass.thickness + 1;
  const x = [n[1] * dir[2] - n[2] * dir[1], n[2] * dir[0] - n[0] * dir[2], n[0] * dir[1] - n[1] * dir[0]];
  const end = (v) => lift(p.map((q, k) => q + v * x[k]), t);
  return [{ pts: [end(-9), end(9)], open: true, cut: true }];
}
const renderNote = h('p', { class: 'lp-help', hidden: true }, T('render.none'));
// Export is three jobs, one at a time: what the glass is like, the pattern to
// cut from, and the holder to print. Each opens on its main thing, with the
// rest folded under it; the switch between them stays in sight.
const exportParts = {
  glass: h('div', {},
    h('div', { class: 'lp-row lp-row-end' },
      keep(numberField(T('thickness'), () => settings.glass.thickness, (v) => { settings.glass.thickness = v; recomputeSetting(); tapeField.refresh(); }, { min: 0, max: 20, step: 0.1 })),
      keep(numberField(T('gap'), () => settings.glass.gap, (v) => { settings.glass.gap = v; recomputeSetting(); }, { min: 0, max: 10, step: 0.1 })),
      keep(numberField(T('round'), () => settings.glass.round, (v) => { settings.glass.round = v; recomputeSetting(); }, { min: 0, max: 20, step: 0.5 }))),
    about('refHelp', 'gapHelp', 'roundHelp'),
    section('render', T('render'), true, ...renderFields, renderNote, about('render.help'))),
  pattern: h('div', {},
    totals,
    h('div', { class: 'lp-buttons' }, btn(T('download'), () => download(), 'btn btn-primary'), btn(T('print'), () => printPattern())),
    about('sheetHelp'),
    coverSec,
    section('outlines', T('outlines'), false,
      h('div', { class: 'lp-buttons' }, btn(T('outlines.download'), () => downloadOutlines()), btn(T('outlines.open'), () => openInSvgPanels())),
      about('outlinesHelp')),
    section('sheet', T('sheet'), true, sheet)),
  holder: h('div', {}, jigFields, about('jig.help'), jigMore, cutSec),
};
const partField = segField(T('part'), EXPORT_PARTS.map((k) => [k, T(`part.${k}`)]), () => settings.part, (v) => showPart(v));
partField.classList.add('lp-part');
const exportTab = h('div', { class: 'lp-export' }, partField, Object.values(exportParts));
function showPart(k) {
  const moved = settings.part !== k;
  settings.part = k;
  for (const [p, el] of Object.entries(exportParts)) el.hidden = p !== k;
  if (!moved) return;
  save();
  partField.refresh();
  // (Up to its start, if the one before was scrolled down.)
  if (exportTab.getBoundingClientRect().top < partField.getBoundingClientRect().top) exportTab.scrollIntoView({ block: 'start' });
  coverSoon();
  showCut();
  view.setOverlays(restOverlays());
}
showPart(settings.part);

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
const designFile = () => toFile(design, settings, N.compactNet, compactTints, designName, new Date(), photo);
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
    // (A design without a cover, from before there were any: only who makes them.)
    cover: s.cover || { author: settings.cover.author },
  }));
  const d = loadDesign(r.design);
  if (!d) { Object.assign(settings, prev); announce(T('file.damaged')); return false; }
  select([], true);
  jigCache = null;
  commit(d);
  jigNote.refresh();
  updateRender();
  setName(r.name || fallback);
  setPhoto(r.photo);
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
// The first are the stages; Designs stands apart.
const tabs = [['sculpt', sculptTab], ['draw', drawTab], ['panels', panelsTab], ['export', exportTab], ['designs', designsTab]];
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
  // (The floating box follows too, when the stage was changed from a key.)
  if (panelOpen) { panelTitle.textContent = T(`tab.${tabs[i][0]}`); boxBtns.forEach((b, j) => b.setAttribute('aria-expanded', String(j === i))); }
  if (tabs[i][0] === 'export') renderSheet();
  // Picking a stage's tab moves to that stage.
  if (STAGES.includes(tabs[i][0]) && settings.stage !== tabs[i][0]) setStage(tabs[i][0]);
  updateRender();
}
// The finished lamp shows in the Export stage.
function updateRender() {
  const shown = settings.stage === 'export';
  const on = settings.render.on && shown;
  const ok = view.setRender(on);
  view.setJig(on && ok && settings.jig.show ? jigTris() : null);
  renderNote.hidden = ok;
  canvas.dataset.render = String(on && ok);
}
const tablist = h('div', { class: 'lp-tablist', role: 'tablist', 'aria-label': T('tabs') }, tabBtns);
tablist.addEventListener('keydown', (e) => {
  const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  // From the tab with the focus (the stage's own tab may be another).
  const at = Math.max(0, tabBtns.indexOf(document.activeElement)), from = tabBtns.includes(document.activeElement) ? at : currentTab;
  if (d) { e.preventDefault(); showTab((from + d + tabs.length) % tabs.length, true); }
  if (e.key === 'Home') { e.preventDefault(); showTab(0, true); }
  if (e.key === 'End') { e.preventDefault(); showTab(tabs.length - 1, true); }
});

// Keyboard shortcuts, listed in a dialog (? opens it).
const KEYS = ['tools', 'hole', 'sculpt', 'sides', 'size', 'turn', 'band', 'move', 'push', 'merge', 'split', 'curve', 'nodeKind', 'relax', 'multi', 'delete', 'escape', 'draw', 'svg', 'view', 'pan', 'zoom', 'toggles', 'undo', 'file', 'help'];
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
// Touch: a button that puts the view back after pinching (Home, on a keyboard).
const homeBtn = h('button', { type: 'button', class: 'lp-home', 'aria-label': T('home'), title: T('home'), hidden: true, onclick: () => { view.home(); announce(T('viewCentred')); } }, ico('home'));
view.onDraw(() => { homeBtn.hidden = !narrow.matches || !view.moved(); });
const canvasWrap = h('div', { class: 'lp-canvas-wrap' }, canvas, ctxBar, penBar, svgBar, homeBtn);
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
  ...(STAGES.includes(k) ? { 'data-stage': k, 'aria-pressed': String(settings.stage === k) } : {}),
  onclick: () => stageClick(i),
}, T(`tab.${k}`)));
// A stage's button: a different stage moves to it (its panel showing if
// the panel was open); the stage already in, opens or closes its panel.
function stageClick(i) {
  const k = tabs[i][0];
  if (STAGES.includes(k) && settings.stage !== k) {
    setStage(k);
    if (panelOpen) { showTab(i); panelTitle.textContent = T(`tab.${k}`); boxBtns.forEach((b, j) => b.setAttribute('aria-expanded', String(j === i))); setInsets(); }
    return;
  }
  togglePanel(i);
}
// On a phone, the stages are a row over the lamp.
const stageBtns = STAGES.map((k) => h('button', {
  type: 'button', class: 'lp-stage-btn', 'data-stage': k, 'aria-pressed': String(settings.stage === k), onclick: () => setStage(k),
}, T(`tab.${k}`)));
const stageBar = h('div', { class: 'lp-stages', role: 'group', 'aria-label': T('stages') }, stageBtns);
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
    main.insertBefore(stageBar, main.querySelector('.lp'));
    optSheet.body.prepend(toolPanel, settingsEl, keysBtn, introEl);
    main.insertBefore(toolbar, printArea);
    main.insertBefore(pop, toolbar);
    for (const el of [topBar, toolBox, panelBox]) el.remove();
  } else {
    closePop();
    pop.remove();
    optSheet.close();
    moreBtn.remove();
    stageBar.remove();
    const sep = () => h('span', { class: 'lp-top-sep', 'aria-hidden': 'true' });
    topBar.replaceChildren(status, h('span', { class: 'lp-top-gap' }), undoBtn, redoBtn, sep(), h('span', { class: 'lp-top-group', role: 'group', 'aria-label': T('stages') }, boxBtns.slice(0, STAGES.length)), sep(), boxBtns[STAGES.length], helpBtn);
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
if (!narrow.matches && matchMedia('(min-width: 1200px)').matches) togglePanel(STAGES.indexOf(settings.stage), false, false);
else showTab(STAGES.indexOf(settings.stage));


// Design changes --------------------------------------------------------

// Gaps: the parts of the lamp no piece covers, left without glass unless
// they're filled. All of them, or the ones round some points.
function fillGapsAt(from = null) {
  const net = fillGaps(design.net, shape, design.shape, settings.fill.kind, editOpts(), from);
  if (net === design.net) { announce(T('gaps.none')); return; }
  select([], true);
  commit({ ...design, net });
  announce(T('gaps.filled'));
}
const fillAllGaps = () => fillGapsAt();
function showGaps() {
  const c = coverage(design.net, shape);
  gapNote.textContent = T(`gaps.${c}`);
  gapSection.hidden = c === 'closed';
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
// Sculpting and drawing show the bare shape, smooth, with the lead lines
// drawn on it (and, while drawing, the pieces they make lightly tinted):
// flat glass would hide the shape being drawn on. Panels shows the pieces,
// Export the finished lamp.
const bareStage = () => settings.stage === 'sculpt' || settings.stage === 'draw';
let wiresFor = null, areasTimer = 0, areasAt = 0, areasTook = 0;
let gapsFor = null;
const wireOf = (net, k) => {
  // (A straight line follows the shape too: a point every few mm of it.)
  const e = net.edges[k], n = e.c ? 0 : Math.max(6, Math.min(64, Math.ceil(dist(surf(net.nodes[e.a]), surf(net.nodes[e.b])) / 4)));
  const Q = N.curvePoints(net, shape, k, n);
  return { pts: Q.map(surf), n: Q.map((q) => shape.frame(q.th, Math.min(1, Math.max(0, q.t))).n), q: Q, wire: true };
};
// (Kept with the lines: picking looks at every one of them.)
const WIRES = new WeakMap();
function wireAt(net, k) {
  let c = WIRES.get(net);
  if (c?.shape !== shape) WIRES.set(net, c = { shape, list: [] });
  if (c.list[k]) return c.list[k];
  // A line an edit left alone (as a drag leaves most) is as it was.
  const e = net.edges[k], A = net.nodes[e.a], B = net.nodes[e.b], was = WIRED.get(e);
  if (was?.shape === shape && was.A === A && was.B === B) return (c.list[k] = was.wire);
  const wire = wireOf(net, k);
  WIRED.set(e, { shape, A, B, wire });
  return (c.list[k] = wire);
}
const WIRED = new WeakMap();
function showBare() {
  const on = bareStage();
  view.setBare(on);
  const net = design.net;
  if (!on) {
    // Panels: the glass, with the gaps left empty and the lines that are
    // part of no piece drawn over them. Export has only the glass.
    view.setAreas(null);
    if (settings.stage !== 'panels') { view.setWires(null); view.setGlass(null); view.setFit(null); return; }
    if (gapsFor?.net !== net || gapsFor.shape !== shape) {
      const F = N.faces(net, shape), parts = new Set(F.flatMap((f) => f.he.map((e) => e >> 1))), used = new Set(net.edges.keys());
      // (A line that sticks out past the pieces, where it crosses others, is
      // drawn too.)
      flatOf(net).edges.forEach((_, fk) => { if (!parts.has(fk)) used.delete(lineOfFlat(net, fk)); });
      gapsFor = { net, shape, list: net.edges.map((_, k) => k).filter((k) => !used.has(k)).map((k) => wireAt(net, k)), used, glass: (th, t) => N.faceAt(net, shape, { th: wrap(th), t }) >= 0 };
    }
    view.setWires(gapsFor.list);
    view.setGlass(gapsFor.glass);
    showFit();
    return;
  }
  view.setGlass(null);
  view.setFit(null);
  // While something's dragged the lines follow every move, the tints of the
  // pieces only as often as they take little of the time (and once it rests).
  clearTimeout(areasTimer);
  const wait = drag && wiresFor?.shape === shape && wiresFor.net !== net ? areasAt + Math.max(40, 6 * (areasTook + view.areasCost())) - performance.now() : 0;
  if (wait > 0) {
    areasTimer = setTimeout(() => { if (drag && bareStage()) showBare(); }, wait);
    view.setWires(net.edges.map((_, k) => wireAt(net, k)));
    return;
  }
  if (wiresFor?.net !== net || wiresFor.shape !== shape || wiresFor.tints !== design.tints) {
    const t0 = performance.now(), list = net.edges.map((_, k) => wireAt(net, k));
    const F = N.faces(net, shape), holes = new Set(N.holeFaces(net, shape)), tint = tintFaces(net, shape, design.tints);
    const areas = F.map((f, i) => ({ pts: f.pts, tint: tint.get(i) ?? null, hole: holes.has(i) }));
    wiresFor = { net, shape, tints: design.tints, list, areas };
    areasAt = performance.now();
    areasTook = areasAt - t0;
  }
  view.setWires(wiresFor.list);
  view.setAreas(settings.stage === 'draw' ? wiresFor.areas : null);
}

// Draw: every line gone but the rims (Undo brings them back).
function clearLines() {
  select([], true);
  commit({ ...design, net: blankNet(), tints: [] });
  announce(T('linesCleared'));
}
// Export: loose lines (ending in nothing) taken away, for cutting.
function trimLoose() {
  const n = N.looseEnds(design.net).length;
  if (!n) return;
  select([], true);
  commit({ ...design, net: N.finishLines(design.net, shape) });
  announce(T('loose.trimmed', { n }));
}
function showLoose() {
  const n = N.looseEnds(design.net).length;
  looseRow.hidden = !n;
  looseNote.textContent = n ? T('loose.count', { n }) : '';
}

function refreshFields() {
  fields.forEach((f) => f.refresh());
  profileEditor.set(design.shape.pts);
  shapeFields.forEach((f) => f.refresh());
  undoBtn.disabled = !past.length;
  redoBtn.disabled = !future.length;
}

function commit(next, base = design) {
  if (next.net !== base.net) {
    const sh = next.shape === base.shape ? shape : buildShape(next.shape);
    // Every piece takes the colour of the piece its middle was in.
    if (next.tints === base.tints) next.tints = carryTints(base.net, next.net, sh, base.tints);
    // So do the pieces painted for the holder.
    if (next.hold === base.hold) next.hold = carryTints(base.net, next.net, sh, base.hold);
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
  showLoose();
  showGaps();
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
    // An answer numbered some other way (a worker still cached from an older
    // version of the page) would draw everything between the wrong points:
    // from then on it's worked out here.
    if (!e.data.error && !N.sameNumbering(e.data.sum, N.numbering(j.net, j.shape))) {
      worker.terminate();
      worker = null;
      if (!computeFrame) computeFrame = requestAnimationFrame(runCompute);
      return;
    }
    if (e.data.error) failed(j.id, e.data.error);
    else finish(j.id, { net: j.net, verts: e.data.verts, faces: e.data.faces, pattern: e.data.pattern, quick: j.quick });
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
// Draw and Sculpt show no glass: while something's dragged there, nothing is
// worked out. Letting go asks for it, also when nothing changed in the end
// (settleUp).
const resting = () => bareStage() && !!(drag || stroke);
function settleUp() {
  if (bareStage()) showBare();
  if (!canvas.dataset.ready || result?.quick) requestCompute();
}
function requestCompute() {
  rev++;
  // Only a result for the current design counts as ready (tests wait on this).
  delete canvas.dataset.ready;
  if (computeFrame || computeTimer || job || resting()) return;
  const wait = !worker && drag && computeCost > 30 ? computeEnd + Math.max(150, 2 * computeCost) - performance.now() : 0;
  if (wait > 0) computeTimer = setTimeout(() => { computeTimer = 0; if (!computeFrame) computeFrame = requestAnimationFrame(runCompute); }, wait);
  else computeFrame = requestAnimationFrame(runCompute);
}
function runCompute() {
  computeFrame = 0;
  if (job || resting()) return;
  const id = rev;
  if (worker) {
    job = { id, net: design.net, shape, quick: !!drag };
    worker.postMessage({ id, design: { shape: design.shape, net: design.net, tints: design.tints }, glass: settings.glass, quick: job.quick });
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
  jigNote.refresh();
  showLabels();
  showSelection();
  const tot = r.pattern.totals;
  const text = tot.pieces ? T('status', { pieces: tot.pieces, shapes: tot.shapes, warnings: tot.warnings }) : T('statusNone');
  if (!drag && !stroke && status.textContent !== text) status.textContent = text;
  clearTimeout(sheetTimer);
  sheetTimer = setTimeout(() => {
    renderTotals();
    if (tabs[currentTab][0] === 'export') renderSheet();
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
  // While painting for the holder, the held pieces are blue and the rest
  // clear, in place of their colours.
  let { faces } = r, { pieces } = r.pattern;
  if (settings.tool === 'hold') {
    const held = paintedFaces(), mark = (i) => (held.has(i) ? HOLD_BLUE : 'clear');
    faces = faces.map((f, i) => ({ ...f, tint: mark(i) }));
    pieces = pieces.map((p, i) => ({ ...p, tint: mark(p.face ?? i) }));
  }
  view.setMesh({ verts: r.verts, faces, warn: r.pattern.pieces.map((p) => p.warn.length > 0), solids, pieces, glass: { ...settings.glass, foil: foilOver() } });
  showFit();
  if (settings.jig.show) updateRender();
}
// How far over the gap asked for (mm) a seam is marked, and marked as wide.
const FIT_SOME = 1.5, FIT_WIDE = 3;
function showFit() {
  const on = settings.fit && settings.stage === 'panels' && !!result;
  fitLegend.hidden = fitList.hidden = !settings.fit;
  if (!on) { view.setFit(null); return; }
  const r = result, P = r.pattern.pieces;
  r.seams ||= seamFit(r, r.pattern, settings.glass).sort((a, b) => b.over - a.over);
  const hi = settings.glass.thickness;
  const at = (i, v) => { const p = P[i], k = r.faces[p.face].v.indexOf(v), { c, e1, e2, n } = p.frame, [x, y] = p.ref[k]; return [0, 1, 2].map((d) => c[d] + e1[d] * x + e2[d] * y + n[d] * hi); };
  view.setFit({
    seams: r.seams.map((s) => ({
      level: s.over >= FIT_WIDE ? 2 : s.over >= FIT_SOME ? 1 : 0,
      n: P[s.a].frame.n.map((x, d) => x + P[s.b].frame.n[d]),
      edges: s.edges.map((e) => e.map((v) => mul(add(at(s.a, v), at(s.b, v)), 0.5))),
    })),
  });
  // The worst, one of each kind of seam (its copies are alike).
  const seen = new Set(), list = [];
  for (const s of r.seams) {
    const key = [P[s.a].group, P[s.b].group].sort((a, b) => a - b).join();
    if (s.over < FIT_SOME || list.length === 8) break;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push(s);
  }
  fitList.replaceChildren(...(list.length ? list.map((s) => h('li', {}, h('button', { type: 'button', class: 'lp-link', onclick: () => showSeam(s) },
    T('fit.seam', { a: P[s.a].label, b: P[s.b].label, gap: fmt(s.gap, 1), step: fmt(s.step, 1) })))) : [h('li', { class: 'lp-help' }, T('fit.none'))]));
}
// Turns to a seam and selects the pieces on both sides.
function showSeam(s) {
  if (!result || result.net !== design.net || result.seams?.includes(s) !== true) return;
  const F = result.faces, P = result.pattern.pieces, n = norm(add(P[s.a].frame.n, P[s.b].frame.n));
  if (settings.tool !== 'select') setTool('select');
  select([refOf(design.net, 'piece', F[P[s.a].face].nf), refOf(design.net, 'piece', F[P[s.b].face].nf)]);
  const [v] = s.edges[s.edges.length >> 1], V = result.verts;
  if (!view.facing([V[v * 3], V[v * 3 + 1], V[v * 3 + 2]], n)) view.turnTo(n);
  if (narrow.matches) optSheet.close();
}
// A selected piece, or two side by side: how they fit, in words.
function fitText(R) {
  if (settings.stage !== 'panels' || result?.net !== design.net || !R.every((r) => r.kind === 'piece') || R.length > 2) return '';
  const P = result.pattern.pieces, at = R.map((r) => P.findIndex((p) => result.faces[p.face].nf === r.i));
  if (at.includes(-1)) return '';
  const seams = result.seams ||= seamFit(result, result.pattern, settings.glass).sort((a, b) => b.over - a.over);
  if (R.length === 2) {
    const s = seams.find((x) => at.includes(x.a) && at.includes(x.b));
    return s ? T('fit.seam', { a: P[s.a].label, b: P[s.b].label, gap: fmt(s.gap, 1), step: fmt(s.step, 1) }) : '';
  }
  const own = seams.filter((s) => s.a === at[0] || s.b === at[0]), top = (k) => fmt(Math.max(0, ...own.map((s) => s[k])), 1);
  return T(own.length ? 'fit.piece' : 'fit.alone', { a: P[at[0]].label, dev: fmt(P[at[0]].dev, 1), gap: top('gap'), step: top('step') });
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
    // (Left out while dragging.)
    ['drift', tot.drift === undefined ? '…' : T('mm', { v: fmt(tot.drift, 1) })],
  ];
  totals.replaceChildren(...rows.flatMap(([k, v]) => [h('dt', {}, T(`total.${k}`)), h('dd', {}, String(v))]));
  const items = result.pattern.pieces.filter((p) => p.warn.length).slice(0, 60);
  checks.replaceChildren(...(items.length ? items.map((p) => h('li', {}, h('button', {
    type: 'button', class: 'lp-link',
    onclick: () => showPiece(p),
  }, T('piece', { label: p.label, issues: p.warn.map((w) => T(`warn.${w}`)).join(', ') })))) : [h('li', { class: 'lp-help' }, T('checkNone'))]));
}

const svgText = () => ({
  title: T('svg.title'),
  note: T('svg.note', { t: settings.glass.thickness, g: settings.glass.gap, ref: T(`svg.ref.${settings.glass.ref}`) }),
  count: (n) => T('svg.count', { n }),
  scale: T('svg.scale'),
  overview: T('svg.overview'),
  page: (i, n) => T('svg.page', { i, n }),
  tint: (id) => colourName(id),
});
const parseSvg = (s) => new DOMParser().parseFromString(s, 'image/svg+xml').documentElement;
function renderSheet() {
  if (!result) return;
  const [svg] = sheetSVG(result.pattern, shape, svgText());
  const el = parseSvg(svg);
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', T('sheet'));
  sheet.replaceChildren(document.importNode(el, true));
  coverSoon();
  cutSoon();
}
function download() {
  if (!result) return;
  const [svg] = sheetSVG(result.pattern, shape, svgText());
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
let jigCache = null, jigOf = null, jigKey = '', jigHold = null;
function jigTris() {
  if (!result) return null;
  // (Not in the middle of a stroke: once it ends.)
  if (stroke && jigCache) return jigCache;
  // The segments that will be printed (the first few in a row), or the whole.
  const k = jigSpan(), key = `${k}/${settings.sym.n}`;
  if (jigOf !== result || !jigCache || jigKey !== key || jigHold !== design.hold) {
    const pieces = result.pattern.pieces, painted = paintedFaces();
    let hold = null;
    if (painted.size) hold = painted;
    else if (k) { const seg = segmentsOf(pieces, settings.sym.n); hold = new Set(); pieces.forEach((p, i) => { if (seg[i] >= 0 && seg[i] < k) hold.add(p.face ?? i); }); }
    jigCache = buildJig(result, pieces, settings.glass, settings.jig, hold);
    jigOf = result; jigKey = key; jigHold = design.hold;
    ridgeNote.show(jigCache.ridges);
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
  saveFile(new Blob([stl(tris)], { type: 'model/stl' }), paintedFaces().size ? 'lamp-jig-painted.stl' : k ? `lamp-jig-${k}-of-${settings.sym.n}.stl` : 'lamp-jig.stl');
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
async function printPattern() {
  if (!result) return;
  // (Fits both A4 and US Letter, with the sheet's own 10 mm margins.)
  const pages = sheetSVG(result.pattern, shape, svgText(), COVER_PAGE);
  if (settings.cover.on) {
    const cover = makeCover(1600), src = cover.match(/<image [^>]*href="([^"]+)"/)?.[1];
    pages.unshift(cover);
    // (Ready before the page is printed, or it comes out blank.)
    if (src) { const img = new Image(); img.src = src; await img.decode().catch(() => {}); }
  }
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
  if (tool === 'hold') return holdAt(d, hit);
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
// Holder: the piece the stroke starts on says whether it adds pieces to the
// painted ones or takes them out.
function holdAt(d, hit) {
  const fi = N.faceAt(d.net, shape, hit);
  if (fi < 0 || N.holeFaces(d.net, shape).has(fi)) return d;
  stroke.add ??= !tintFaces(d.net, shape, d.hold).has(fi);
  const hold = setTint(d.net, shape, d.hold || [], fi, stroke.add ? HOLD : null);
  return hold === (d.hold || []) || hold === d.hold ? d : { ...d, hold };
}
// The painted pieces, as faces of the result.
function paintedFaces() {
  if (!result || !design?.hold?.length) return new Set();
  const on = tintFaces(result.net, shape, design.hold);
  return new Set(result.faces.flatMap((f, i) => (on.has(f.nf) ? [i] : [])));
}
function setHold(hold) {
  commit({ ...design, hold });
  sayHold();
}
const sayHold = () => { const n = design.hold.length; announce(n ? T(n === 1 ? 'hold.one' : 'hold.now', { n }) : T('hold.none')); };
// Paints the pieces held as the settings are (the whole lamp, or the
// segments), to add to or take from.
function holdStart() {
  if (!result || design.hold?.length) return;
  const k = jigSpan(), { net } = design, seg = segmentsOf(result.pattern.pieces, settings.sym.n);
  let hold = [];
  result.pattern.pieces.forEach((p, i) => {
    if (!k || (seg[i] >= 0 && seg[i] < k)) hold.push({ ...N.insidePoint(net, shape, result.faces[p.face ?? i].nf), c: HOLD });
  });
  if (hold.length) setHold(hold);
}
function setColour(id) {
  settings.paint.colour = id;
  save();
  refreshFields();
  announce(T('colourNow', { colour: colourName(id) }));
}

// Erase marks what its brush passes over (and the copies), and that goes
// when it's let go, so what goes shows first: whole lines, each up to where
// it meets others, or nodes, each as deleting a node does (the lines either
// side become one, or it joins its nearest neighbour).
function eraseHits(hit) {
  const net = design.net, r = eraseRadius(), out = [], centres = N.transforms(settings.sym).map((g) => surf(g.f(hit)));
  if (settings.erase.by === 'nodes') {
    net.nodes.forEach((n, i) => { if (!bareRim(net, i) && centres.some((c) => dist(nodePos(i), c) < r)) out.push(i); });
    return out;
  }
  net.edges.forEach((e, k) => {
    if (isRimLine(net, k)) return;
    const w = wireAt(net, k), P = w.pts, far = w.ball ||= ballOf(P);
    // (Most lines are nowhere near the brush.)
    if (!centres.some((c) => dist(c, far.c) < far.r + r)) return;
    if (centres.some((c) => P.some((b, i) => i && dist3(c, P[i - 1], b) < r))) out.push(k);
  });
  return out;
}
// A ball round some points: its middle and radius.
const ballOf = (P) => { const c = mul(add(P[0], P[P.length - 1]), 0.5); return { c, r: Math.max(...P.map((p) => dist(p, c))) }; };
// How far point p is from the segment a–b, in 3D.
function dist3(p, a, b) {
  const u = sub(b, a), l2 = dot(u, u), f = l2 ? Math.max(0, Math.min(1, dot(sub(p, a), u) / l2)) : 0;
  return dist(p, add(a, mul(u, f)));
}
const isRimLine = (net, k) => { const a = net.nodes[net.edges[k].a], b = net.nodes[net.edges[k].b]; return a.rim >= 0 && a.rim === b.rim; };
// A node of a rim that no line comes to: part of the shape, not the drawing.
const bareRim = (net, i) => net.nodes[i].rim >= 0 && N.adjacency(net)[i].every((k) => isRimLine(net, k));
function markErase(hit) {
  if (!stroke) return;
  for (const i of eraseHits(hit)) stroke.erase.add(i);
}
const eraseMarks = (ids) => ids.map((i) => (settings.erase.by === 'nodes' ? { node: nodePos(i), active: true } : { pts: linePts(design.net, i), open: true }));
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
  else if (settings.tool === 'hold') showMesh();
  else requestCompute();
}
function extendStroke(hit) {
  const last = stroke.pts[stroke.pts.length - 1];
  const P = shape.point(last.th, last.t), Q = shape.point(hit.th, hit.t), d = dist(P, Q);
  const spacing = settings.tool === 'stamp' ? stampSpacing() : settings.tool === 'sculpt' ? settings.sculpt.radius * DAB : settings.tool === 'paint' || settings.tool === 'hold' ? 5 : eraseRadius() * 0.5;
  if (d < spacing) return;
  // (Off the shade and back on elsewhere: it goes on from there, not across.)
  const f = jumps(last, hit) ? 1 : spacing / d;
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
  else if (settings.tool === 'hold') showMesh();
  else requestCompute();
  if (f < 1 && d - spacing >= spacing) extendStroke(hit);
}
function endStroke() {
  const { base, pts } = stroke;
  if (stroke.erase) {
    const ids = [...stroke.erase];
    stroke = null;
    view.setOverlays(restOverlays());
    if (!ids.length) { settleUp(); return; }
    const nodes = settings.erase.by === 'nodes';
    const next = nodes ? N.dissolveNodes(base.net, shape, ids, settings.sym) : N.deleteLines(base.net, shape, ids, {});
    if (next === base.net) { settleUp(); announce(T('deleteNo')); return; }
    commit({ ...base, net: next });
    announce(T(nodes ? 'erased' : 'erasedLines', { n: ids.length }));
    return;
  }
  // A click is a stroke of one dab: the rest of its share goes on now.
  if (settings.tool === 'sculpt' && pts.length === 1 && settings.sculpt.mode !== 'smooth') {
    design = { ...design, shape: E.sculptDab(design.shape, shape, pts[0].th, pts[0].t, { ...settings.sculpt, strength: settings.sculpt.strength * (1 - dabShare) }, settings.sym) };
  }
  stroke = null;
  view.setOverlays(restOverlays());
  if (design === base) { settleUp(); return; }
  const next = design;
  design = base;
  commit(next, base);
  if (settings.tool === 'hold') sayHold();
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
  if (tool === 'svg') return svgOverlays();
  if (tool === 'look') return restOverlays();
  if (tool === 'stamp') {
    const pts = stampOutline(snap(hit), null);
    return G.map((g, k) => ({ pts: pts.map((q) => surf(g.f(q))), dash: k > 0 }));
  }
  if (tool === 'erase') {
    // The brush, and what it would take (or has marked so far).
    const marked = eraseMarks(stroke?.erase ? [...stroke.erase] : eraseHits(hit));
    return [...nodeOverlays(), ...marked, ...G.map((g) => { const q = g.f(hit); return { pts: circle(q.th, q.t, eraseRadius()), dash: true }; })];
  }
  if (tool === 'sculpt') {
    const r = settings.sculpt.radius;
    return G.map((g) => { const q = g.f(hit); return { pts: circle(q.th, q.t, r), dash: true }; });
  }
  if (tool === 'paint' || tool === 'open') {
    const fi = N.faceAt(design.net, shape, hit);
    return fi < 0 ? [] : pieceCopies(design.net, fi).map((f, k) => ({ pts: pieceOutline(design.net, f), dash: k > 0 }));
  }
  if (tool === 'hold') {
    const fi = N.faceAt(design.net, shape, hit);
    return fi < 0 ? [] : [{ pts: pieceOutline(design.net, fi) }];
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
// The line between two nodes; of several (two curves with the same ends), the
// one whose middle is nearest m.
const midOf = (net, k) => N.curvePoints(net, shape, k, 2)[1];
function edgeOf(net, a, b, m) {
  let best = -1, bd = Infinity;
  net.edges.forEach((e, k) => {
    if (!((e.a === a && e.b === b) || (e.a === b && e.b === a))) return;
    const q = m && midOf(net, k), d = q ? Math.hypot(N.wpi(q.th - m.th), q.t - m.t) : 0;
    if (d < bd) { bd = d; best = k; }
  });
  return best;
}
const isCurve = (net, k) => !!net.edges[k]?.c;
// The lines as worked out (curves as points, numbered after the nodes; see
// N.flat), and where each of those points is on the shade.
const flatOf = (net) => N.flat(net, shape);
const flatNode = (net, i) => (i < net.nodes.length ? net.nodes[i] : flatOf(net).nodes[i]);
// Line k as worked out: the points along it, end to end (indices as flatOf).
const CHAINS = new WeakMap();
function lineIdx(net, k) {
  const F = flatOf(net);
  if (F === net) return [net.edges[k].a, net.edges[k].b];
  let C = CHAINS.get(F);
  if (!C) {
    C = net.edges.map((e) => [e.a]);
    F.edges.forEach((e, fk) => C[F.src[fk]].push(e.b));
    CHAINS.set(F, C);
  }
  return C[k];
}
// The line a line as worked out is part of.
const lineOfFlat = (net, fk) => { const F = flatOf(net); return F === net ? fk : F.src[fk]; };
function refOf(net, kind, i) {
  if (kind === 'node') return { kind, q: pos(net.nodes[i]) };
  if (kind === 'line') { const e = net.edges[i]; return { kind, a: pos(net.nodes[e.a]), b: pos(net.nodes[e.b]), m: midOf(net, i) }; }
  return { kind, q: N.insidePoint(net, shape, i) };
}
function find(net, r) {
  if (r.kind === 'node') return N.nodeAt(net, r.q, 1e-7);
  if (r.kind === 'line') {
    const a = N.nodeAt(net, r.a, 1e-7), b = N.nodeAt(net, r.b, 1e-7);
    return a < 0 || b < 0 ? -1 : edgeOf(net, a, b, r.m);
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
    else if (r.kind === 'line') { out.add(net.edges[r.i].a); out.add(net.edges[r.i].b); }
    // (Its corners: not the points along its curves.)
    else F[r.i]?.v.forEach((v) => { if (v < net.nodes.length) out.add(v); });
  }
  return [...out];
}
function select(list, quiet = false) {
  sel = list;
  showSelection();
  if (!quiet) announce(selText());
}
function toggle(pick) {
  const R = resolved(), at = R.findIndex((r) => r.kind === pick.kind && r.i === pick.i);
  keepSel(design.net, at >= 0 ? R.filter((_, k) => k !== at) : [...R, pick]);
  showSelection();
  announce(selText());
}
const lineLength = (net, k) => { const P = lineIdx(net, k).map((i) => surf(flatNode(net, i))); let l = 0; for (let j = 1; j < P.length; j++) l += dist(P[j - 1], P[j]); return l; };
function selText() {
  const R = resolved(), net = design.net;
  if (!R.length) return T('sel.none');
  const fit = fitText(R);
  if (fit) return fit;
  if (R.length > 1) return T('sel.many', { n: R.length });
  const r = R[0];
  if (r.kind === 'node') { const n = net.nodes[r.i]; return T(n.rim >= 0 ? 'sel.rimNode' : 'sel.node', { d: fmt(n.d || 0, 1) }); }
  if (r.kind === 'line') {
    return T(isCurve(net, r.i) ? 'sel.curve' : 'sel.line', { l: fmt(lineLength(net, r.i), 0) });
  }
  const f = N.faces(net, shape)[r.i];
  return T(N.holeFaces(net, shape).has(r.i) ? 'sel.hole' : 'sel.piece', { n: f.v.filter((v) => v < net.nodes.length).length });
}

// Where a node is drawn: as worked out (pushed in or out to flatten the
// glass), or on the shade until that's done.
function nodePos(i) {
  const net = design.net;
  // (On the bare shape, where the lines are drawn.)
  if (bareStage()) return surf(flatNode(net, i));
  if (result && result.net === net) { const V = result.verts; return [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]]; }
  const n = flatNode(net, i), f = shape.frame(n.th, n.t);
  return add(f.p, mul(f.n, n.d || 0));
}
// The shade's normal at every node, for hiding the ones round the back.
// (Kept with each node: a drag moves only a few.)
let normalsFor = null;
const NORMAL = new WeakMap();
function normalAt(q) {
  let c = NORMAL.get(q);
  if (c?.shape !== shape) NORMAL.set(q, c = { shape, n: shape.frame(q.th, q.t).n });
  return c.n;
}
function normals() {
  const net = design.net;
  if (normalsFor?.net !== net || normalsFor.shape !== shape) normalsFor = { net, shape, n: net.nodes.map(normalAt) };
  return normalsFor.n;
}
const segDist2 = (x, y, a, b) => {
  const ux = b[0] - a[0], uy = b[1] - a[1], l2 = ux * ux + uy * uy;
  const s = l2 ? Math.max(0, Math.min(1, ((x - a[0]) * ux + (y - a[1]) * uy) / l2)) : 0;
  return Math.hypot(x - a[0] - ux * s, y - a[1] - uy * s);
};
// The node, line or piece under a client position: nodes first, then
// lines, then the piece (or hole) the point is in.
// (`skip`: nodes left out, and with them their lines.)
function pickAt(x, y, touch = false, want = { nodes: true, lines: true, pieces: true }) {
  const net = design.net, Nn = normals();
  const to = view.projector();
  let best = null, bd = touch ? 22 : 12;
  const S = net.nodes.map((_, i) => {
    if (bareRim(net, i) || noGlass(net, i) || want.skip?.includes(i)) return null;
    const p = nodePos(i);
    const s = to(p);
    return Math.hypot(s[0] - x, s[1] - y) < bd && view.facing(p, Nn[i]) ? s : null;
  });
  if (want.nodes) S.forEach((s, i) => {
    if (!s) return;
    const d = Math.hypot(s[0] - x, s[1] - y);
    if (d < bd) { bd = d; best = { kind: 'node', i, d }; }
  });
  if (best) return best;
  bd = touch ? 14 : 7;
  // A line anywhere along it, as it's seen; `path`, `j` and `f` say where.
  // (Only the part under the pointer has to be in sight, not its ends.)
  if (want.lines) net.edges.forEach((e, k) => {
    if ((want.rims === false && isRimLine(net, k)) || noGlass(net, k, true)) return;
    if (want.skip && (want.skip.includes(e.a) || want.skip.includes(e.b))) return;
    const P = pathOf(net, k);
    let A = to(P.pts[0]);
    for (let j = 0; j + 1 < P.pts.length; j++) {
      const B = to(P.pts[j + 1]), d = segDist2(x, y, A, B);
      if (d < bd) {
        const ux = B[0] - A[0], uy = B[1] - A[1], f = Math.max(0, Math.min(1, ((x - A[0]) * ux + (y - A[1]) * uy) / (ux * ux + uy * uy || 1)));
        const end = f < 0.5 ? j : j + 1, n = P.n;
        if (view.facing(P.pts[end], n[end]) || view.facing(P.pts[2 * j + 1 - end], n[2 * j + 1 - end])) {
          bd = d;
          best = { kind: 'line', i: k, d, path: P, j, f, seg: [P.q[j], P.q[j + 1]] };
        }
      }
      A = B;
    }
  });
  if (best || !want.pieces) return best;
  const fi = pieceAt(x, y);
  return fi >= 0 ? { kind: 'piece', i: fi } : null;
}
// What Select picks: in Draw only the drawing, nodes and lines, so a click
// or a drag between lines never grabs a piece; the rims are the shape's.
function pickSel(x, y, touch = false) {
  const draw = settings.stage === 'draw', want = { lines: true, pieces: !draw, rims: !draw };
  const p = pickAt(x, y, touch, { ...want, nodes: true });
  // A finger's reach round a node covers short lines: one well nearer wins.
  if (touch && p?.kind === 'node' && p.d > 9) {
    const l = pickAt(x, y, true, { ...want, pieces: false });
    if (l && l.d < p.d - 5) return l;
  }
  return p;
}
// How far along line k (0 to 1, from its a end) a client position is.
function alongAt(k, x, y) {
  const P = pathOf(design.net, k).pts.map(view.projector()), n = P.length - 1;
  let best = Infinity, u = 0.5;
  for (let j = 0; j < n; j++) {
    const a = P[j], b = P[j + 1], ux = b[0] - a[0], uy = b[1] - a[1], l2 = ux * ux + uy * uy || 1;
    const f = Math.max(0, Math.min(1, ((x - a[0]) * ux + (y - a[1]) * uy) / l2));
    const d = Math.hypot(a[0] + ux * f - x, a[1] + uy * f - y);
    if (d < best) { best = d; u = (j + f) / n; }
  }
  return u;
}
// Where lines cross with no node, near a client position: { th, t, p, d }.
function crossingAt(x, y, reach) {
  const F = flatOf(design.net), to = view.projector();
  let best = null;
  if (F !== design.net) for (let i = design.net.nodes.length; i < F.nodes.length; i++) {
    const q = F.nodes[i];
    if (!q.x) continue;
    const p = nodePos(i), c = to(p), d = Math.hypot(c[0] - x, c[1] - y);
    if (d < (best?.d ?? reach) && view.facing(p, shape.frame(q.th, q.t).n)) best = { ...pos(q), p, d };
  }
  return best;
}
// A double-click on a line adds a node there, as in a vector drawing app;
// where lines cross, one that joins them.
function addNodeAt(x, y, touch = false) {
  const p = pickSel(x, y), c = crossingAt(x, y, touch ? 22 : 12);
  if (c && !(p?.kind === 'node' && p.d < c.d)) {
    commit({ ...design, net: N.joinCrossing(design.net, shape, c, settings.sym) });
    select([{ kind: 'node', q: pos(c) }], true);
    announce(T('crossJoined'));
    return;
  }
  if (p?.kind !== 'line' || isRimLine(design.net, p.i)) return;
  const net = design.net, u = Math.min(0.95, Math.max(0.05, alongAt(p.i, x, y)));
  const next = N.splitLines(net, shape, [p.i], settings.sym, u);
  const at = net.edges[p.i].c ? next.nodes[net.nodes.length] : next.nodes.find((n) => N.nodeAt(net, n, 1e-7) < 0);
  if (!at) return;
  commit({ ...design, net: next });
  select([{ kind: 'node', q: pos(at) }], true);
  announce(T('split'));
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
const pieceOutline = (net, fi) => N.faces(net, shape)[fi].v.map((v) => (net === design.net ? nodePos(v) : surf(flatNode(net, v))));
// Line k as it shows, end to end.
const linePts = (net, k) => (net === design.net ? pathOf(net, k).pts : lineIdx(net, k).map((i) => surf(flatNode(net, i))));
// Line k as it's seen: along the shade while drawing (and where it bounds no
// glass), straight between its points where it's the edge of flat glass.
// { pts, n (the shade's normals), q (where they are on it), wire }.
function pathOf(net, k) {
  if (bareStage() || (gapsFor?.net === net && !gapsFor.used.has(k))) return wireAt(net, k);
  const Q = lineIdx(net, k).map((i) => flatNode(net, i));
  return { pts: lineIdx(net, k).map(nodePos), q: Q, get n() { return Q.map((o) => shape.frame(o.th, o.t).n); } };
}
// The place a part f of the way along step j of a path (as seen on screen).
function onPath(P, j, f) {
  const a = P.q[j], b = P.q[j + 1], q = { th: wrap(a.th + N.wpi(b.th - a.th) * f), t: a.t + (b.t - a.t) * f };
  return P.wire ? q : { ...q, p: add(mul(P.pts[j], 1 - f), mul(P.pts[j + 1], f)) };
}

// Every node as a small ring; selected ones filled.
// In Panels only what holds glass shows and can be picked: the nodes and
// lines round openings and empty parts are part of the drawing.
let glassFor = null;
function noGlass(net, i, line = false) {
  if (settings.stage !== 'panels') return false;
  // (A drag there changes no pieces: what's glass stays so until it's let go.)
  if ((glassFor?.net !== net && !(drag && glassFor?.count === net.edges.length)) || glassFor.shape !== shape) {
    const holes = N.holeFaces(net, shape), nodes = new Set(), lines = new Set();
    N.faces(net, shape).forEach((f, fi) => {
      if (holes.has(fi)) return;
      f.v.forEach((v) => nodes.add(v));
      f.he.forEach((e) => lines.add(lineOfFlat(net, e >> 1)));
    });
    glassFor = { net, shape, nodes, lines, count: net.edges.length };
  }
  return !(line ? glassFor.lines : glassFor.nodes).has(i);
}
function nodeOverlays(active = new Set()) {
  const Nn = normals(), out = [];
  design.net.nodes.forEach((_, i) => bareRim(design.net, i) || noGlass(design.net, i) || out.push({ node: nodePos(i), n: Nn[i], active: active.has(i) }));
  return out;
}
// What the view shows for the tool with no pointer over the shade.
function restOverlays() {
  if (settings.tool === 'select') return selectionOverlays();
  if (settings.tool === 'look') return [...resolved().map((r) => ({ pts: pieceOutline(design.net, r.i) })), ...cutMark()];
  if (settings.tool === 'draw') return drawOverlays();
  if (settings.tool === 'pencil') return axisOverlays();
  if (settings.tool === 'svg') return svgOverlays();
  // Erase works on nodes, so they show.
  if (settings.tool === 'erase') return nodeOverlays();
  return [];
}
function selectionOverlays() {
  const net = design.net, R = resolved(), out = drag?.loose ? snapMark(drag.drop) : [], active = new Set();
  const G = N.transforms(settings.sym);
  for (const r of R) {
    if (r.kind === 'node') {
      active.add(r.i);
      // Its copies, which move with it: a ring round each.
      for (const [j] of N.orbit(net, r.i, settings.sym)) if (j !== r.i) out.push({ copy: nodePos(j) });
      // The handles of the curves that meet there.
      if (R.length === 1) out.push(...nodeHandleOverlays(net, r.i));
    } else if (r.kind === 'line') {
      const e = net.edges[r.i], A = net.nodes[e.a], B = net.nodes[e.b], mid = midOf(net, r.i);
      for (const g of G) {
        const j = edgeOf(net, N.nodeAt(net, g.f(A)), N.nodeAt(net, g.f(B)), g.f(mid));
        if (j >= 0 && j !== r.i) out.push({ pts: linePts(net, j), open: true, dash: true });
      }
      out.push({ pts: linePts(net, r.i), open: true });
      if (R.length === 1 && isCurve(net, r.i)) out.push(...handleOverlays(net, r.i));
    } else {
      pieceCopies(net, r.i).forEach((f, k) => out.push({ pts: pieceOutline(net, f), dash: k > 0 }));
    }
  }
  return [...out, ...nodeOverlays(active)];
}

// A curve's two handles: from each end to its control point, as in a
// vector drawing app.
function handleOverlays(net, k) {
  const fr = N.curveFrame(net, shape, k), e = net.edges[k];
  const h1 = surf(fr.to(fr.C[1])), h2 = surf(fr.to(fr.C[2]));
  return [
    { pts: [nodePos(e.a), h1], open: true, free: true, dash: true, thin: true },
    { pts: [nodePos(e.b), h2], open: true, free: true, dash: true, thin: true },
    { handle: h1 }, { handle: h2 },
  ];
}
// At a node: each curve's handle there.
const nodeHandleList = (net, i) => N.nodeHandles(net, i).filter((h) => isCurve(net, h.k));
function nodeHandleOverlays(net, i) {
  return nodeHandleList(net, i).flatMap((h) => {
    const fr = N.curveFrame(net, shape, h.k), p = surf(fr.to(fr.C[h.end === 0 ? 1 : 2]));
    return [{ pts: [nodePos(i), p], open: true, free: true, dash: true, thin: true }, { handle: p }];
  });
}
// The handle of the selected curve (or of a curve at the selected node)
// under a client position, if any. At a smooth node, its other handle
// (in line with this one) comes along to stay in line.
function handleAt(x, y, reach = 12) {
  const R = resolved();
  if (R.length === 1 && R[0].kind === 'node') {
    const net = design.net, i = R[0].i, H = nodeHandleList(net, i);
    for (const h of H) {
      const fr = N.curveFrame(net, shape, h.k), [hx, hy] = view.toClient(surf(fr.to(fr.C[h.end === 0 ? 1 : 2]))), d = Math.hypot(hx - x, hy - y);
      if (d >= reach) continue;
      const all = N.nodeHandles(net, i);
      let pair = null;
      if (all.length === 2) {
        const o = all.find((g) => g.k !== h.k), q = net.nodes[i], Rn = shape.radius(q.th, q.t), L = shape.L;
        const a = [h.v[0] * Rn, h.v[1] * L], b = [o.v[0] * Rn, o.v[1] * L], la = Math.hypot(...a), lb = Math.hypot(...b);
        if (la > 1e-6 && lb > 1e-6 && (a[0] * b[0] + a[1] * b[1]) / (la * lb) < -0.996 && isCurve(net, o.k)) pair = { k: o.k, end: o.end, len: lb, node: i };
      }
      return { k: h.k, end: h.end === 0 ? 1 : 2, pair, d };
    }
    return null;
  }
  if (R.length !== 1 || R[0].kind !== 'line') return null;
  const net = design.net, k = R[0].i;
  if (!isCurve(net, k)) return null;
  const fr = N.curveFrame(net, shape, k);
  for (const end of [1, 2]) {
    const [hx, hy] = view.toClient(surf(fr.to(fr.C[end])));
    const d = Math.hypot(hx - x, hy - y);
    if (d < reach) return { k, end, d };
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
    // (Pushing nodes in or out is for panels: a drawing lies on the shape.)
    const drawing = settings.stage === 'draw';
    CTX.forEach((b) => { b.hidden = ![...kinds].every((k) => b.kinds.includes(k)) || (drawing ? b.key === 'in' || b.key === 'out' : !ADJUST.includes(b.key)); });
    ctxDelete.hidden = !drawing;
    ctxMulti.hidden = kinds.has('piece') && !multiMode;
    // Straighten only for a curve.
    const anyCurve = R.some((r) => r.kind === 'line' && isCurve(design.net, r.i));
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
// from where they are now. A curve whose end moves comes along, as in a
// vector drawing app: the end's handle moves with it.
function moveNodes(net, ids, start, dth, dt) {
  return moveTo(net, ids.map((i, k) => [i, { th: wrap(start[k].th + dth), t: start[k].t + dt }]));
}
// Nodes to places, with their copies.
function moveTo(net, targets) {
  const moves = new Map();
  for (const [i, q] of targets) for (const [j, p] of N.dragTargets(net, i, q, settings.sym)) if (!moves.has(j)) moves.set(j, p);
  return N.moveNodes(net, shape, [...moves]);
}

function mergeSel() {
  const R0 = resolved();
  if (R0.length && R0.every((r) => r.kind === 'node')) mergeNodesSel(R0);
}
// Nodes merge into one, in their middle, as joining nodes does in a vector
// drawing app.
function mergeNodesSel(R) {
  if (R.length < 2) { announce(T('mergeTwoNodes')); return; }
  // Loose ends go to the one node among them that isn't loose, if there's one.
  const net = design.net, firm = R.filter((r) => !isLoose(net, r.i));
  const next = N.mergeNodes(net, shape, R.map((r) => r.i), settings.sym, firm.length === 1 ? firm[0].i : -1);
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
  const net = design.net, lines = resolved().filter((r) => r.kind === 'line');
  if (!lines.length) return;
  // Each splits at its middle (a curve into two curves that keep its shape).
  const mids = lines.map((r) => N.curvePoints(net, shape, r.i, 2)[1]);
  const next = N.splitLines(net, shape, lines.map((r) => r.i), settings.sym);
  commit({ ...design, net: next });
  select(mids.map((q) => ({ kind: 'node', q: pos(next.nodes[N.nodeAt(next, q, 1e-6)] || q) })), true);
  announce(T('split'));
}
function curveSel(dir) {
  const lines = resolved().filter((r) => r.kind === 'line');
  if (!lines.length) return;
  // A line bows into a curve, a curve bends further (or back): its middle
  // pushed sideways, its handles alike.
  const net = design.net, ends = lines.map((r) => { const e = net.edges[r.i]; return [net.nodes[e.a], net.nodes[e.b]]; });
  const next = N.curveLines(net, shape, lines.map((r) => r.i), settings.sym, 0.08 * dir);
  if (next === net) {
    const mirror = settings.sym.mirror && lines.every((r) => N.onMirrorLine(net, r.i, settings.sym, shape));
    announce(T(mirror ? 'curveMirror' : lines.some((r) => isCurve(net, r.i)) ? 'blocked' : 'curveNo'));
    return;
  }
  commit({ ...design, net: next });
  // The curves stay selected, to bend further.
  sel = ends.map(([A, B]) => ({ kind: 'line', a: pos(A), b: pos(B) }));
  showSelection();
  announce(T('curved'));
}
// Opening: a click takes the glass out of an area the lines close off (and
// its copies), or puts it back.
function openAt(hit) {
  const net = design.net, fi = hit ? N.faceAt(net, shape, hit) : -1;
  if (fi < 0) { announce(T('open.none')); return; }
  const on = !N.holeFaces(net, shape).has(fi);
  commit({ ...design, net: N.setHole(net, shape, fi, on, settings.sym) });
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
function fillAt(hit) {
  if (!hit) return;
  const fi = N.faceAt(design.net, shape, hit);
  // A gap: filled up to the lines round it, with its copies.
  if (fi < 0) { fillGapsAt(N.transforms(settings.sym).map((g) => g.f(hit))); return; }
  const net = fillPiece(design.net, fi);
  if (net === design.net) { announce(T('fillSmall')); return; }
  commit({ ...design, net });
  announce(T('filled'));
}
// Selected curves become straight lines, as far as they can without
// crossing anything.
function straightenSel() {
  const net = design.net, R = resolved().filter((r) => r.kind === 'line' && isCurve(net, r.i));
  if (!R.length) return;
  let next = net, f = 1;
  for (const r of R) {
    const e = net.edges[r.i], k = edgeOf(next, N.nodeAt(next, net.nodes[e.a]), N.nodeAt(next, net.nodes[e.b]), midOf(net, r.i));
    if (k < 0) continue;
    const res = N.setCurve(next, shape, k, null, settings.sym);
    next = res.net;
    f = Math.min(f, res.f);
  }
  if (next === net) { announce(T('blocked')); return; }
  commit({ ...design, net: next });
  showSelection();
  announce(T(f < 1 ? 'blocked' : 'straightened'));
}
// Nodes made smooth (their two lines run through without a corner) or
// corners (each line heads straight at its other handle), with copies.
function nodeKindSel(corner) {
  const R = resolved().filter((r) => r.kind === 'node');
  if (!R.length) return;
  let next = design.net, any = false;
  for (const r of R) {
    const i = N.nodeAt(next, design.net.nodes[r.i]);
    if (i < 0) continue;
    const res = N.setNodeKind(next, shape, i, corner, settings.sym);
    if (res.f >= 1) { next = res.net; any = true; }
  }
  if (!any) { announce(T(corner ? 'cornerNo' : 'smoothNo')); return; }
  commit({ ...design, net: next });
  keepSel(next, R);
  showSelection();
  announce(T(corner ? 'cornered' : 'smoothed'));
}
function relaxSel() {
  const net = design.net, R = resolved(), ids = nodesOf(net, R);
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
    if (r.kind === 'line') lines.add(r.i);
    if (r.kind === 'piece') F[r.i].he.forEach((h2) => lines.add(lineOfFlat(net, h2 >> 1)));
  }
  const nodes = R.filter((r) => r.kind === 'node').map((r) => net.nodes[r.i]);
  let next = lines.size ? N.deleteLines(net, shape, [...lines], settings.sym) : net;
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
  const out = [...axisOverlays(), ...nodeOverlays()];
  if (drawPts.length) {
    const pts = drawHover && !pen?.moved ? [...drawPts, drawHover] : drawPts;
    if (pts.length >= 2) {
      const path = drawPath(pts, false);
      out.push({ pts: stepped(path).map(seen), open: true });
      // Its copies, dashed, so symmetry shows while drawing.
      N.transforms(settings.sym).slice(1).forEach((g) => out.push({ pts: stepped(path).map((q) => surf(g.f(q))), open: true, dash: true }));
    }
    drawPts.forEach((q, k) => {
      out.push({ dot: seen(q), active: k === 0 && drawPts.length >= 2 });
      if (q.h && k >= drawPts.length - 2) {
        const a = handleEnd(q, -1), b = handleEnd(q, 1);
        // A handle snapped along a line or a curve: that tangent shows.
        if (q.tan) {
          const l = 3 * Math.hypot(q.h[0], q.h[1]);
          out.push({ pts: Array.from({ length: 17 }, (_, j) => surf(tangentToShape(q, ((j - 8) / 8) * l * q.tan[0], ((j - 8) / 8) * l * q.tan[1]))), open: true, free: true, dash: true, thin: true });
        }
        out.push({ pts: [surf(a), seen(q), surf(b)], open: true, free: true, dash: true }, { node: surf(a) }, { node: surf(b) });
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
// The symmetry's axes, for the magnet: each a line up the lamp, as points
// on the shade and where they show (null round the back).
const AXIS_STEPS = 32;
function axisLines() {
  return axesOf(settings.sym).map((th) => {
    const pts = Array.from({ length: AXIS_STEPS + 1 }, (_, k) => surf({ th, t: k / AXIS_STEPS }));
    return { th, pts, line: pts.map((p, k) => (view.facing(p, shape.frame(th, k / AXIS_STEPS).n) ? view.toClient(p) : null)) };
  });
}
const showsAxes = () => settings.magnet && MAGNET_TOOLS.includes(settings.tool);
// They show, faintly, while they can be snapped to, with a mark at the top
// and the bottom.
function axisOverlays() {
  if (!showsAxes()) return [];
  const out = [];
  for (const th of axesOf(settings.sym)) {
    if (settings.snap.axes) out.push({ pts: Array.from({ length: AXIS_STEPS + 1 }, (_, k) => surf({ th, t: k / AXIS_STEPS })), open: true, dash: true, thin: true, faint: true });
    if (settings.snap.axisPoints) for (const t of [0, 1]) out.push({ tick: surf({ th, t }), n: shape.frame(th, t).n });
  }
  return out;
}
// Points along a line's straight stretches, so it shows lying on the shade.
const stepped = (path) => path.flatMap((q, k) => {
  const b = path[k + 1];
  if (!b || q.cv || b.cv) return [q];
  const d = N.wpi(b.th - q.th), m = Math.max(1, Math.min(32, Math.ceil(dist(surf(q), surf(b)) / 6)));
  return [q, ...Array.from({ length: m - 1 }, (_, i) => ({ th: wrap(q.th + (d * (i + 1)) / m), t: q.t + ((b.t - q.t) * (i + 1)) / m }))];
});
// The points to snap to besides nodes, nearest first on screen: the middles
// of lines, and on the axes their top, their bottom and where they cross a
// line.
function snapPoint(x, y, on, axes, reach) {
  const net = design.net, F = flatOf(net);
  let best = null, bd = reach;
  const to = view.projector();
  const offer = (p, n, make) => {
    const c = to(p), d = Math.hypot(c[0] - x, c[1] - y);
    if (d < bd && view.facing(p, typeof n === 'function' ? n() : n)) { bd = d; best = { ...make(), d }; }
  };
  const along = (ia, ib, f, more) => {
    const A = flatNode(net, ia), B = flatNode(net, ib), q = { th: wrap(A.th + N.wpi(B.th - A.th) * f), t: A.t + (B.t - A.t) * f };
    const p = bareStage() ? surf(q) : add(mul(nodePos(ia), 1 - f), mul(nodePos(ib), f));
    offer(p, () => shape.frame(q.th, q.t).n, () => ({ ...q, p, seg: [A, B], ...more }));
  };
  if (on.crossings) { const c = crossingAt(x, y, bd); if (c) { bd = c.d; best = { ...c, snap: 'crossing' }; } }
  if (on.mids) net.edges.forEach((e, k) => {
    if (isRimLine(net, k)) return;
    const P = pathOf(net, k), half = P.half;
    if (half) { offer(half.p, half.n, () => ({ ...half.q, seg: half.seg, snap: 'mid', edge: k })); return; }
    const L = P.pts.slice(1).map((p, i) => dist(P.pts[i], p));
    let left = L.reduce((s, l) => s + l, 0) / 2, i = 0;
    while (i < L.length - 1 && left > L[i]) left -= L[i++];
    const q = onPath(P, i, L[i] > 0 ? left / L[i] : 0.5);
    const at = { q, p: q.p || surf(q), n: shape.frame(q.th, q.t).n, seg: [P.q[i], P.q[i + 1]] };
    // (Kept with the line, where that is.)
    if (P.wire) P.half = at;
    offer(at.p, at.n, () => ({ ...q, seg: at.seg, snap: 'mid', edge: k }));
  });
  if (on.axisPoints) {
    for (const { th } of axes) for (const t of [0, 1]) offer(surf({ th, t }), shape.frame(th, t).n, () => ({ th, t, snap: 'axisPoint', what: t ? 'axisBottom' : 'axisTop', axis: true }));
    for (const c of axisCrossings(F, axes.map((a) => a.th))) along(c.a, c.b, c.f, { th: c.th, snap: 'axisPoint', what: 'axisCross', axis: true });
  }
  return best;
}
// The point under the pointer. With the magnet on, as its switches say: on
// a node if one is close on screen; else another point (snapPoint); else on
// a line, or on one of the symmetry's axes, whichever is nearer, at the
// point of it that's under the pointer (worked out on screen, along the line
// as it shows: worked out on the shade, a click at the top opening or on a
// slant could land well along it); else in line with the last point put
// down, round the lamp or straight up it. On an axis, both: level with the
// last point. With the magnet off, or Ctrl held, just where the pointer is.
// Either way a point just off the lamp lands on its edge or rim.
// The point keeps where it shows (`p`) and what it snapped to (`snap`).
// A finger reaches further than a mouse pointer.
function drawSnap(x, y, free = false, touch = false) {
  const net = design.net, magnet = settings.magnet && !free;
  if (!magnet) return view.pickNear(x, y);
  const on = settings.snap, pick = pickAt(x, y, touch, on);
  const axes = on.axes || on.axisPoints ? axisLines() : [];
  const point = snapPoint(x, y, on, axes, touch ? 20 : 10);
  // (A node wins, unless another point is clearly nearer.)
  if (pick?.kind === 'node' && !(point && point.d < pick.d - 3)) return { ...pos(net.nodes[pick.i]), p: nodePos(pick.i), snap: 'node', node: pick.i };
  if (point) return point;
  // In line with the last point (or the first, to close a shape square).
  const refs = !on.align ? [] : (settings.tool === 'draw' ? [drawPts[drawPts.length - 1], drawPts[0]] : []).filter(Boolean);
  let axis = null;
  if (on.axes) for (const a of axes) { const q = nearestOn(a.line, x, y); if (q && q.d < (axis?.d ?? (touch ? 16 : 9))) axis = { ...q, th: a.th, pts: a.pts }; }
  if (pick?.kind === 'line' && !(axis && axis.d < pick.d)) {
    const { path: P, j, f } = pick;
    return { ...onPath(P, j, alongSeen(P.pts[j], P.pts[j + 1], f)), snap: 'line', edge: pick.i, seg: pick.seg };
  }
  if (axis) {
    const { th, k, pts } = axis, t = (k + alongSeen(pts[k], pts[k + 1], axis.f)) / AXIS_STEPS;
    const at = view.toClient(surf({ th, t }));
    let row = null;
    for (const r of refs) {
      const c = view.toClient(surf({ th, t: r.t })), d = Math.hypot(c[0] - at[0], c[1] - at[1]);
      if (d < (row?.d ?? 8) && Math.abs(N.wpi(r.th - th)) > 1e-6) row = { d, t: r.t };
    }
    return { th, t: row ? row.t : t, snap: 'axis', axis: true, row: !!row, ...(row ? { what: 'axisLevel' } : {}) };
  }
  const hit = view.pickNear(x, y);
  if (!hit) return hit;
  const at = view.toClient(surf(hit)), off = (q) => { const c = view.toClient(surf(q)); return Math.hypot(c[0] - at[0], c[1] - at[1]); };
  let row = null, col = null;
  for (const r of refs) {
    const dr = off({ th: hit.th, t: r.t }), dc = off({ th: r.th, t: hit.t });
    if (dr < 8 && (!row || dr < row.d) && Math.abs(r.t - hit.t) > 1e-6) row = { d: dr, t: r.t };
    if (dc < 8 && (!col || dc < col.d) && Math.abs(N.wpi(r.th - hit.th)) > 1e-6) col = { d: dc, th: r.th };
  }
  if (!row && !col) return hit;
  return { th: col ? col.th : hit.th, t: row ? row.t : hit.t, snap: 'guide', row: !!row, col: !!col };
}
// How far along from pa to pb in 3D a point fs of the way along on screen
// is, in perspective.
function alongSeen(pa, pb, fs) {
  const A = view.toClient(pa), B = view.toClient(pb), ux = B[0] - A[0], uy = B[1] - A[1], l2 = ux * ux + uy * uy || 1;
  let lo = 0, hi = 1;
  for (let k = 0; k < 20; k++) {
    const m = (lo + hi) / 2, c = view.toClient(add(mul(pa, 1 - m), mul(pb, m)));
    if (((c[0] - A[0]) * ux + (c[1] - A[1]) * uy) / l2 < fs) lo = m; else hi = m;
  }
  return (lo + hi) / 2;
}
// Where a drawn point shows: on the line or node it snapped to, as drawn
// (the glass can stand a little off the shade), else on the shade.
const seen = (q) => q.p || surf(q);
// Guides for a snapped point: the mirror line, or the row and column it
// lines up on, near it.
function snapGuides(q) {
  if (!q) return [];
  const out = q.axis ? [mirrorOverlay(q)] : [];
  if (q.row) out.push({ pts: Array.from({ length: 33 }, (_, k) => surf({ th: q.th + ((k - 16) / 16) * 0.8, t: q.t })), open: true, dash: true, thin: true });
  if (q.col) out.push({ pts: Array.from({ length: 25 }, (_, k) => surf({ th: q.th, t: k / 24 })), open: true, dash: true, thin: true });
  return out;
}
// The marker for where a click will land, shaped by what it snapped to.
// (Also on the canvas as data-snap, for tests.)
function snapMark(q) {
  const what = q?.what || q?.snap || '';
  canvas.dataset.snap = what;
  const text = touch?.text || (what ? T(`snapped.${what}`) : '');
  return q ? [{ snap: seen(q), kind: q.snap || 'free', text, touch: !!touch }] : [];
}
// Directions a pen node's handles can snap to, as handle vectors (see
// tangentToShape): along the lines at the node or on the line it's on
// (tangent to them), and round the lamp and straight up it.
function handleDirs(q) {
  const net = design.net, f = shape.frame(q.th, q.t);
  const gth = dot(shape.dth(q.th, q.t), f.e1) || 1, gt = dot(shape.dt(q.th, q.t), f.e2) || 1;
  const vec = (o) => { const v = [N.wpi(o.th - q.th) * gth, (o.t - q.t) * gt], l = Math.hypot(v[0], v[1]); return l > 1e-9 ? [v[0] / l, v[1] / l] : null; };
  const out = [[1, 0], [0, 1]];
  if (q.snap === 'node') {
    // Along each line at it (a curve's first step, so its tangent).
    const F = flatOf(net);
    const vs = F.edges.filter((e) => e.a === q.node || e.b === q.node).map((e) => vec(flatNode(net, e.a === q.node ? e.b : e.a))).filter(Boolean);
    out.push(...vs);
    // Through a curve: the tangent of the curve, between its two lines.
    if (vs.length === 2) { const d = [vs[0][0] - vs[1][0], vs[0][1] - vs[1][1]], l = Math.hypot(d[0], d[1]); if (l > 1e-9) out.push([d[0] / l, d[1] / l]); }
  } else if (q.seg) {
    const v = vec(q.seg[1]) || vec(q.seg[0]);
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
const nearFirst = (q, reach = 14) => {
  if (drawPts.length < 2) return false;
  const [x0, y0] = view.toClient(surf(drawPts[0])), [x1, y1] = view.toClient(surf(q));
  return Math.hypot(x1 - x0, y1 - y0) < reach;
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
  drawPts.push({ th: hit.th, t: hit.t, h: null, p: hit.p, snap: hit.snap, node: hit.node, edge: hit.edge, seg: hit.seg });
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
  if (Math.hypot(e.clientX - pen.x, e.clientY - pen.y) < (pen.touch ? 8 : 4) && !pen.moved) return;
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
  const d = settings.magnet && settings.snap.handles && !e.ctrlKey && !e.metaKey ? snapHandle(h, handleDirs(q)) : null;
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
  if (p.touch && !p.moved) { if (drawPts.length >= 2) finishDraw(); return; }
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
  drawPts = [];
  drawHover = null;
  pen = null;
  drawOverlay();
  addDrawn([pts], closed);
}
// Drawn lines (points, those along curves marked cv) into the design.
function addDrawn(lines, closed) {
  const net = lines.reduce((n, pts) => withDrawn(n, pts, closed), design.net);
  if (net.edges.length === design.net.edges.length && N.faces(net, shape).length === N.faces(design.net, shape).length) {
    announce(T('draw.loose'));
    return false;
  }
  commit({ ...design, net });
  announce(T(closed ? 'draw.closed' : 'draw.done'));
  return true;
}
function withDrawn(net, pts, closed) {
  const sym = settings.sym;
  const endSnap = Math.min(4, 5 * mmPerPx(pts[0]));
  // Drawing adds lines and leaves the ones there alone. Only an outline
  // across a mirror line is cut to its share, to meet its own mirror image.
  const step = Math.PI / Math.max(1, sym.n), sides = new Set(pts.map((q) => { const f = q.th / step; return Math.abs(f - Math.round(f)) < 1e-4 ? null : Math.floor(f); }));
  sides.delete(null);
  const over = closed && sym.mirror && sides.size > 1;
  return N.mendMirrorSlivers(over ? N.stampOutline(net, shape, ccw(pts), { sym, snap: 1.5 })
    : N.addLines(net, shape, pts, { sym, snap: 1.5, endSnap, closed }), shape, sym);
}

// Pencil: a line drawn by hand, as it's dragged; let go, it's smoothed and
// fitted with as few curves as follow it (within about a millimetre, more
// with Smoothing up), joined smoothly at nodes, as a pen line would be.
let scribble = null;
function pencilDown(e) {
  const at = drawSnap(e.clientX, e.clientY, e.ctrlKey || e.metaKey, e.pointerType === 'touch');
  if (!at) { orbit = { x: e.clientX, y: e.clientY, moved: 0 }; return; }
  scribble = { runs: [[{ th: at.th, t: at.t }]], off: false, start: at, x: e.clientX, y: e.clientY };
  pencilOverlay();
}
function pencilMove(e) {
  const sc = scribble, near = view.pickNear(e.clientX, e.clientY, 5);
  // (Just past a rim is on the rim.)
  const on = near && (near.t === 0 || near.t === 1) ? near : view.pickClient(e.clientX, e.clientY);
  // Off the shade the line stops at the edge, and coming back on starts
  // another: following the edge round would put lines all over the lamp.
  if (!on) {
    if (!sc.off) { const edge = view.pickNear(e.clientX, e.clientY, 60), P = sc.runs[sc.runs.length - 1]; if (edge && P.length && !jumps(P[P.length - 1], edge)) P.push(edge); }
    sc.off = true;
    pencilOverlay();
    return;
  }
  let P = sc.runs[sc.runs.length - 1];
  const last = P[P.length - 1], [x0, y0] = view.toClient(surf(last));
  if (jumps(last, on) || (sc.off && Math.hypot(e.clientX - x0, e.clientY - y0) > 8)) sc.runs.push(P = []);
  else if (Math.hypot(e.clientX - x0, e.clientY - y0) < 3) return;
  sc.off = false;
  P.push({ th: on.th, t: on.t });
  pencilOverlay();
}
// Whether the way over the shade from a to b isn't the way between them on
// screen: b is on another part of the lamp than a (round the edge, or past
// an opening), not further along.
function jumps(a, b) {
  const A = view.toClient(surf(a)), C = view.toClient(surf(b)), l = Math.hypot(C[0] - A[0], C[1] - A[1]), dth = N.wpi(b.th - a.th);
  if (Math.abs(dth) > 2) return true;
  return [0.25, 0.5, 0.75].some((f) => {
    const q = surf({ th: a.th + dth * f, t: a.t + (b.t - a.t) * f }), [x, y] = view.toClient(q);
    return Math.hypot(x - A[0] - (C[0] - A[0]) * f, y - A[1] - (C[1] - A[1]) * f) > 12 + 0.35 * l;
  });
}
function pencilOverlay() {
  const out = [...axisOverlays(), ...nodeOverlays()];
  for (const P of scribble?.runs || []) {
    if (P.length < 2) continue;
    out.push({ pts: P.map(surf), open: true });
    N.transforms(settings.sym).slice(1).forEach((g) => out.push({ pts: P.map((q) => surf(g.f(q))), open: true, dash: true }));
  }
  view.setOverlays(out);
}
function pencilUp(e) {
  const sc = scribble, { runs } = sc, last = runs[runs.length - 1];
  scribble = null;
  pencilOverlay();
  const end = sc.off ? null : drawSnap(e.clientX, e.clientY, e.ctrlKey || e.metaKey, e.pointerType === 'touch');
  const lines = [];
  let anyClosed = false;
  for (const run of runs) {
    const P = run.slice();
    if (P.length < 3) continue;
    // Ends on what they were let go over (a node or line), and closed when
    // let go near where it started.
    const [sx, sy] = view.toClient(surf(P[0]));
    const closed = runs.length === 1 && !sc.off && P.length > 8 && Math.hypot(e.clientX - sx, e.clientY - sy) < 14;
    if (run === runs[0]) P[0] = { th: sc.start.th, t: sc.start.t };
    if (closed) P[P.length - 1] = { ...P[0] };
    else if (run === last && end && !jumps(P[P.length - 1], end)) P[P.length - 1] = { th: end.th, t: end.t };
    const tol = Math.max(0.4, settings.pencil.smooth * 0.35 * Math.min(4, 3 * mmPerPx(P[0])));
    const pts = fitStroke(P, tol, closed);
    if (!pts) continue;
    const path = N.alongMirrors(pts, shape, settings.sym);
    if (closed && path.length > 2) path.pop();
    lines.push(path);
    anyClosed ||= closed;
  }
  if (lines.length) addDrawn(lines, anyClosed);
}
// A hand-drawn stroke (shape points) as points along a few cubics: evened
// out to steps of about 2 mm, smoothed, then fitted (Schneider's way: each
// cubic least squares through its points with its end tangents fixed, split
// where it's furthest off). Points between nodes are marked cv.
function fitStroke(P0, tol, closed) {
  // Unwrapped, so a stroke round the back doesn't jump.
  const U = [{ th: P0[0].th, t: P0[0].t }];
  for (let k = 1; k < P0.length; k++) U.push({ th: U[k - 1].th + N.wpi(P0[k].th - P0[k - 1].th), t: P0[k].t });
  const mm = (a, b) => { const R = Math.max(1, shape.radius(wrap(a.th), Math.min(1, Math.max(0, a.t)))); return Math.hypot((b.th - a.th) * R, (b.t - a.t) * shape.L); };
  // Even steps.
  let len = 0;
  const L = [0];
  for (let k = 1; k < U.length; k++) L.push((len += mm(U[k - 1], U[k])));
  if (len < 3) return null;
  const n = Math.max(4, Math.round(len / 2)), Q = [];
  for (let i = 0, k = 0; i <= n; i++) {
    const d = (i / n) * len;
    while (k < U.length - 2 && L[k + 1] < d) k++;
    const f = L[k + 1] > L[k] ? (d - L[k]) / (L[k + 1] - L[k]) : 0;
    Q.push({ th: U[k].th + (U[k + 1].th - U[k].th) * f, t: U[k].t + (U[k + 1].t - U[k].t) * f });
  }
  // Smoothed, ends kept.
  for (let r = 0; r < 3; r++) {
    const S = Q.map((q) => ({ ...q }));
    for (let i = 1; i < Q.length - 1; i++) {
      S[i].th = (Q[i - 1].th + 2 * Q[i].th + Q[i + 1].th) / 4;
      S[i].t = (Q[i - 1].t + 2 * Q[i].t + Q[i + 1].t) / 4;
    }
    Q.splice(0, Q.length, ...S);
  }
  // Tangents (shape coordinates), from neighbours; at the ends of a closed
  // stroke, across the join.
  const last = Q.length - 1;
  const tan = (i) => {
    const a = i > 0 ? Q[i - 1] : closed ? { th: Q[last - 1].th - (Q[last].th - Q[0].th), t: Q[last - 1].t } : Q[0];
    const b = i < last ? Q[i + 1] : closed ? { th: Q[1].th + (Q[last].th - Q[0].th), t: Q[1].t } : Q[last];
    return [b.th - a.th, b.t - a.t];
  };
  // In the tangent plane at a, in mm (as the pen's handles are).
  const frameAt = (a) => {
    const w = { th: wrap(a.th), t: Math.min(1 - 1e-4, Math.max(1e-4, a.t)) }, f = shape.frame(w.th, w.t);
    const gth = dot(shape.dth(w.th, w.t), f.e1) || 1, gt = dot(shape.dt(w.th, w.t), f.e2) || 1;
    return { w, to: (q) => [(q.th - a.th) * gth, (q.t - a.t) * gt], dir: ([dth, dt]) => { const v = [dth * gth, dt * gt], l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l]; } };
  };
  const bez = (c, u) => { const r = 1 - u; return [0, 1].map((d) => r * r * r * c[0][d] + 3 * r * r * u * c[1][d] + 3 * r * u * u * c[2][d] + u * u * u * c[3][d]); };
  const out = [];
  const fit = (i, j, depth) => {
    const F = frameAt(Q[i]), X = Q.slice(i, j + 1).map(F.to), t1 = F.dir(tan(i)), t2 = F.dir(tan(j)).map((v) => -v);
    const p0 = X[0], p3 = X[X.length - 1], chord = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]);
    const D = [0];
    for (let k = 1; k < X.length; k++) D.push(D[k - 1] + Math.hypot(X[k][0] - X[k - 1][0], X[k][1] - X[k - 1][1]));
    const u = D.map((d) => d / (D[D.length - 1] || 1));
    let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
    u.forEach((s, k) => {
      const r = 1 - s, b0 = r * r * r, b1 = 3 * r * r * s, b2 = 3 * r * s * s, b3 = s * s * s;
      const A1 = [t1[0] * b1, t1[1] * b1], A2 = [t2[0] * b2, t2[1] * b2];
      c00 += A1[0] * A1[0] + A1[1] * A1[1]; c01 += A1[0] * A2[0] + A1[1] * A2[1]; c11 += A2[0] * A2[0] + A2[1] * A2[1];
      const tmp = [X[k][0] - p0[0] * (b0 + b1) - p3[0] * (b2 + b3), X[k][1] - p0[1] * (b0 + b1) - p3[1] * (b2 + b3)];
      x0 += A1[0] * tmp[0] + A1[1] * tmp[1]; x1 += A2[0] * tmp[0] + A2[1] * tmp[1];
    });
    const det = c00 * c11 - c01 * c01;
    let a1 = det ? (x0 * c11 - x1 * c01) / det : 0, a2 = det ? (c00 * x1 - c01 * x0) / det : 0;
    if (!(a1 > chord * 0.05) || !(a2 > chord * 0.05) || a1 > chord * 2 || a2 > chord * 2) a1 = a2 = chord / 3;
    const c = [p0, [p0[0] + t1[0] * a1, p0[1] + t1[1] * a1], [p3[0] + t2[0] * a2, p3[1] + t2[1] * a2], p3];
    let worst = 0, at = -1;
    u.forEach((s, k) => { const b = bez(c, s), e = Math.hypot(b[0] - X[k][0], b[1] - X[k][1]); if (e > worst) { worst = e; at = k; } });
    if (worst > tol && j - i > 3 && depth < 12) {
      const m = Math.min(j - 2, Math.max(i + 2, i + at));
      fit(i, m, depth + 1);
      fit(m, j, depth + 1);
      return;
    }
    // Points along it, in steps of about the pen's.
    const steps = Math.min(64, Math.max(2, Math.round(D[D.length - 1] / drawStep())));
    if (!out.length) out.push({ th: wrap(Q[i].th), t: Q[i].t });
    for (let k = 1; k <= steps; k++) {
      if (k === steps) { out.push({ th: wrap(Q[j].th), t: Q[j].t }); break; }
      const [x, y] = bez(c, k / steps), q = tangentToShape(F.w, x, y);
      out.push({ th: q.th, t: Math.min(1, Math.max(0, q.t)), cv: 1 });
    }
  };
  fit(0, last, 0);
  return out;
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

// An SVG drawing: its lines, laid on the lamp where the view faces, moved,
// sized and turned there, then put down as lines like any drawn.
function openSvg(text, name) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml'), root = doc.documentElement;
  const d = root?.localName === 'svg' && !doc.getElementsByTagName('parsererror').length ? readSvg(root, { byId: (id) => doc.getElementById(id) }) : null;
  if (!d) { announce(T('svg.empty', { name })); return; }
  drawing = d;
  // Its own size if it has one that fits, else about half the lamp's height.
  const big = Math.max(d.w, d.h), fits = Math.min((1.2 * shape.maxR) / d.w, (0.5 * shape.L) / d.h) * big;
  drawing.size = d.mm && d.mm * big <= 1.5 * fits ? d.mm * big : fits;
  startPlacing();
}
function startPlacing() {
  if (settings.stage !== 'draw') setStage('draw');
  const at = view.pickCentre() || { th: 0, t: 0.5 };
  setTool('svg');
  place = { th: at.th, t: at.t, size: Math.min(1000, Math.max(5, drawing.size)), turn: 0, flip: false };
  if (narrow.matches) optSheet.close();
  svgChanged();
  refreshFields();
  canvas.focus({ preventScroll: true });
  announce(T('svg.placing'));
}
function svgChanged() {
  laid = null;
  svgBar.hidden = !place;
  if (settings.tool === 'svg') view.setOverlays(svgOverlays());
}
function layDrawing() {
  if (laid) return laid;
  const scale = place.size / Math.max(drawing.w, drawing.h), { maps, axis } = copyMaps(settings.svg.copies, place, N.transforms(settings.sym));
  // Fewer points for a very detailed drawing; past that, it's refused.
  let lines = null;
  for (const tol of [0.1, 0.3, 0.8]) {
    lines = sizeLines(drawing, scale, tol);
    if (lines.reduce((a, l) => a + l.length, 0) * maps.length <= MAX_POINTS) break;
  }
  lines = layLines(shape, lines, place, place.turn, place.flip);
  laid = { lines, maps, axis, dense: lines.reduce((a, l) => a + l.length, 0) * maps.length > MAX_POINTS };
  return laid;
}
// The frame round it (mm on the paper), a little outside the lines, with a
// square at a corner that sizes it and a round handle above that turns it.
function svgFrame() {
  const k = place.size / Math.max(drawing.w, drawing.h), x = (drawing.w * k) / 2 + 4, y = (drawing.h * k) / 2 + 4;
  const paper = paperAt(shape, place), T2 = turned(place.turn, false);
  return { x, y, at: (px, py) => paper.to(...T2.to(px, py)), knob: [0, -y - 14], corner: [x, y], from: (q) => T2.from(...paper.from(q)), paper };
}
const onShade = (q) => { const c = { th: wrap(q.th), t: Math.min(1, Math.max(0, q.t)) }; return { p: surf(c), n: shape.frame(c.th, c.t).n }; };
function svgOverlays() {
  if (!place) return nodeOverlays();
  const { lines, maps, axis, dense } = layDrawing(), out = [], F = svgFrame();
  if (axis !== null) out.push(mirrorOverlay({ th: axis }));
  // (Too many to draw as they're moved: just the drawing itself.)
  (dense ? maps.slice(0, 1) : maps).forEach((m, k) => lines.forEach((L) => {
    const P = L.map((q) => onShade(m(q)));
    out.push({ pts: P.map((o) => o.p), n: P.map((o) => o.n), open: true, thin: k > 0 });
  }));
  const side = (a, b) => { const P = Array.from({ length: 13 }, (_, i) => onShade(F.at(a[0] + ((b[0] - a[0]) * i) / 12, a[1] + ((b[1] - a[1]) * i) / 12))); return { pts: P.map((o) => o.p), n: P.map((o) => o.n), open: true, dash: true, thin: true }; };
  const { x, y } = F, C = [[-x, -y], [x, -y], [x, y], [-x, y]];
  C.forEach((c, i) => out.push(side(c, C[(i + 1) % 4])));
  out.push(side([0, -y], F.knob), { dot: onShade(F.at(...F.corner)).p, active: true }, { handle: onShade(F.at(...F.knob)).p });
  return out;
}
let svgDrag = null;
// Its handles, then anywhere in its frame; false off it (the view turns).
function svgDown(e) {
  if (!place) return false;
  const F = svgFrame(), near = (pt) => { const [x, y] = view.toClient(onShade(F.at(...pt)).p); return Math.hypot(x - e.clientX, y - e.clientY) < (e.pointerType === 'touch' ? 24 : 14); };
  const hit = view.pickNear(e.clientX, e.clientY, 60), kind = near(F.corner) ? 'size' : near(F.knob) ? 'turn' : null;
  if (!hit) return false;
  if (!kind) { const [x, y] = F.from(hit); if (Math.abs(x) > F.x || Math.abs(y) > F.y) return false; }
  svgDrag = { kind: kind || 'move', from: hit, start: { ...place }, paper: F.paper };
  return true;
}
let svgFrameId = 0;
function svgMove(e) {
  const at = { x: e.clientX, y: e.clientY };
  cancelAnimationFrame(svgFrameId);
  svgFrameId = requestAnimationFrame(() => { if (svgDrag && place) svgMoveNow(at); });
}
function svgMoveNow({ x, y }) {
  const hit = view.pickNear(x, y, 400), { kind, from, start, paper } = svgDrag;
  if (!hit) return;
  if (kind === 'move') {
    place.th = wrap(start.th + N.wpi(hit.th - from.th));
    place.t = Math.min(1, Math.max(0, start.t + hit.t - from.t));
  } else {
    const a = paper.from(from), b = paper.from(hit), la = Math.hypot(...a), lb = Math.hypot(...b);
    if (kind === 'size') place.size = Math.min(1000, Math.max(5, (start.size * lb) / Math.max(1, la)));
    else place.turn = angle(start.turn + ((Math.atan2(b[1], b[0]) - Math.atan2(a[1], a[0])) * 180) / Math.PI);
  }
  svgChanged();
  refreshFields();
}
const angle = (d) => ((((d + 180) % 360) + 360) % 360) - 180;
function flipSvg() { place.flip = !place.flip; svgChanged(); refreshFields(); announce(T('svg.flipped')); }
function cancelSvg() { setTool('select'); announce(T('svg.cancelled')); canvas.focus({ preventScroll: true }); }
function placeSvg() {
  if (!place) return;
  const { lines, maps, dense } = layDrawing();
  if (dense) { announce(T('svg.dense')); return; }
  if (!lines.length) { announce(T('svg.off')); return; }
  drawing.size = place.size;
  const net = N.addPaths(design.net, shape, lines, { maps, snap: 1, endSnap: 2 });
  setTool('select');
  if (net === design.net) return;
  commit({ ...design, net });
  announce(T('svg.placed'));
  canvas.focus({ preventScroll: true });
}

// Dragging a node, a line or a piece (or everything selected, when it's
// part of the selection): its nodes follow the pointer as far as they can
// without lines crossing or pieces getting too thin, and stop there.
let drag = null;
// The end of a line that touches nothing.
const isLoose = (net, i) => net.nodes[i].rim < 0 && N.adjacency(net)[i].length === 1;
// What a loose end dragged to a client position would join: a node, a
// crossing or a line, not its own.
function dropSpot(x, y) {
  const reach = drag.touch ? 20 : 10, pick = pickAt(x, y, drag.touch, { nodes: true, lines: true, skip: drag.loose }), c = crossingAt(x, y, reach);
  if (pick?.kind === 'node' && !(c && c.d < pick.d)) return { ...pos(design.net.nodes[pick.i]), p: nodePos(pick.i), snap: 'node' };
  if (c) return { ...c, snap: 'crossing' };
  if (pick?.kind !== 'line') return null;
  const { path: P, j, f } = pick;
  return { ...onPath(P, j, alongSeen(P.pts[j], P.pts[j + 1], f)), snap: 'line' };
}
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
  // A loose end joins what it's dropped on, copies and all.
  if (ids.length === 1 && list[0].kind === 'node' && isLoose(net, ids[0])) {
    drag.loose = N.orbit(net, ids[0], settings.sym).map(([j]) => j);
    drag.touch = !!e.touch;
  }
  // A line on its own bends where it's grabbed, its ends held, as in a
  // vector drawing app (in Panels only a curve does: a straight one moves).
  if (list.length === 1 && list[0].kind === 'line') {
    const k = list[0].i, mirror = settings.sym.mirror && N.onMirrorLine(net, k, settings.sym, shape);
    if (isCurve(net, k) || (settings.stage === 'draw' && !mirror)) drag.bend = { k, u: alongAt(k, e.clientX, e.clientY) };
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
  drag.next = { clientX: e.clientX, clientY: e.clientY, free: e.ctrlKey || e.metaKey };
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
  drag.drop = drag.loose && !e.free ? dropSpot(e.clientX, e.clientY) : null;
  if (drag.drop) { dth = N.wpi(drag.drop.th - drag.start[0].th); dt = drag.drop.t - drag.start[0].t; }
  // Drawing, nothing is in the way: always straight from where it started.
  const now = settings.stage === 'draw' || drag.loose ? base : design.net;
  let r;
  if (drag.bend || drag.handle) {
    // The curve's handles from where the drag started, with its copies.
    const { k } = drag.bend || drag.handle, fr = N.curveFrame(base, shape, k), d = [dth * fr.R, dt * fr.L];
    let C;
    if (drag.bend) C = N.bendAt(fr.C, drag.bend.u, d);
    else { C = fr.C.map((p) => p.slice()); C[drag.handle.end] = [fr.C[drag.handle.end][0] + d[0], fr.C[drag.handle.end][1] + d[1]]; }
    const c = fr.handles(C);
    // A smooth node's other handle turns with this one, keeping its length.
    const pair = drag.handle?.pair, paired = (net) => {
      if (!pair) return N.setCurve(net, shape, k, c, settings.sym);
      const one = N.setCurve(net, shape, k, c, settings.sym);
      if (one.f < 1) return one;
      const q = one.net.nodes[pair.node], Rn = Math.max(1, shape.radius(q.th, q.t)), L = shape.L;
      const h = N.nodeHandles(one.net, pair.node).find((g) => g.k === k), d = [h.v[0] * Rn, h.v[1] * L], l = Math.hypot(...d) || 1;
      const v = [(-d[0] / l) * pair.len / Rn, (-d[1] / l) * pair.len / L];
      const pe = one.net.edges[pair.k], P = N.controls(one.net, pe);
      const pc = [[P[1][0] - P[0][0], P[1][1] - P[0][1]], [P[2][0] - P[3][0], P[2][1] - P[3][1]]];
      pc[pair.end] = v;
      const two = N.setCurve(one.net, shape, pair.k, pc, settings.sym);
      return two.f < 1 ? { net, f: 0 } : two;
    };
    r = paired(now);
    if (r.f < 1) r = fromBase(r, () => paired(base));
  } else {
    r = moveNodes(now, drag.ids, drag.start, dth, dt);
    if (r.f < 1) r = fromBase(r, () => moveNodes(base, drag.ids, drag.start, dth, dt));
  }
  if (r.f > 0) design = { ...design, net: r.net };
  const blocked = r.f < 1;
  if (blocked) drag.drop = null;
  if (bareStage()) showBare();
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
  if (!d.moved || design === d.base) { settleUp(); return; }
  const next = design;
  design = d.base;
  const joined = d.drop ? N.attach(next.net, shape, d.loose) : null;
  if (joined && joined.net !== next.net) {
    commit({ ...next, net: joined.net }, d.base);
    select([{ kind: 'node', q: joined.at }], true);
    announce(T('attached', { to: T(`snapped.${d.drop.snap}`) }));
    return;
  }
  commit(next, d.base);
  showSelection();
  announce(selText());
}
function cancelDrag() {
  if (!drag) return;
  cancelAnimationFrame(dragFrame);
  dragFrame = 0;
  design = drag.base;
  keepSel(design.net, drag.list);
  drag = null;
  if (bareStage()) showBare();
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
  // In Export it's only shown, not picked for editing.
  if (settings.stage === 'export') lookAt(F.nf);
  else {
    if (settings.tool !== 'select') setTool('select');
    select([refOf(design.net, 'piece', F.nf)]);
  }
}
function lookAt(i) {
  if (settings.tool !== 'look') setTool('look');
  sel = i >= 0 ? [refOf(design.net, 'piece', i)] : [];
  view.setOverlays(restOverlays());
  announce(selText());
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
  const inside = [];
  net.nodes.forEach((_, i) => {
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
// Touch. One finger uses the tool, two only ever move the view, and nothing
// is done until it's clear which: a tool acts when the finger lifts (a tap)
// or has moved, so the first finger of a pinch leaves nothing behind. Where
// the exact place matters (the pen), the finger aims: a ring round it and a
// label above it show what the point snaps to, and it goes down on lifting.
const TAP = 10; // how far a finger may stray and still be a tap (px)
let touch = null, lastDown = 'mouse', lastTap = null;
// The selected thing under a finger, if any.
function selectedAt(x, y) {
  const R = resolved(), net = design.net;
  const node = R.filter((r) => r.kind === 'node').map((r) => { const c = view.toClient(nodePos(r.i)); return { r, d: Math.hypot(c[0] - x, c[1] - y) }; }).sort((a, b) => a.d - b.d)[0];
  if (node && node.d < 28) return node.r;
  for (const want of [{ lines: true }, { pieces: true }]) {
    const p = pickAt(x, y, true, want);
    if (p && R.some((r) => r.kind === p.kind && r.i === p.i) && net) return p;
  }
  return null;
}
function touchDown(e) {
  const x = e.clientX, y = e.clientY, tool = settings.tool, turn = () => { orbit = { x, y, moved: 0 }; };
  if (tool === 'look') { orbit = { x, y, moved: 0, look: true }; return; }
  if (tool === 'select') { touch = { kind: 'select', x, y }; return; }
  if (tool === 'draw') {
    // A drag from the last point pulls out its handles; a tap on it
    // finishes the line.
    const last = drawPts[drawPts.length - 1], c = last && view.toClient(seen(last));
    if (last && Math.hypot(c[0] - x, c[1] - y) < 26 && !nearFirst(last, 1)) {
      pen = { x, y, moved: false, touch: true, before: last.h };
      return;
    }
  }
  if (tool === 'draw') {
    if (!view.pickNear(x, y, 40)) { turn(); return; }
    touch = { kind: 'aim', x, y };
    aim(x, y);
    return;
  }
  if (tool === 'pencil') { pencilDown(e); return; }
  if (tool === 'svg') { if (!svgDown(e)) turn(); return; }
  const hit = view.pickClient(x, y);
  if (tool === 'fill' || tool === 'open') { orbit = { x, y, moved: 0, tap: hit }; return; }
  if (hit) touch = { kind: 'stroke', x, y, hit }; else turn();
}
function aim(x, y) {
  let at = drawSnap(x, y, false, true), text = at?.snap ? T(`snapped.${at.what || at.snap}`) : '';
  touch.close = at && canClose() && nearFirst(at, 22);
  if (touch.close) { at = drawPts[0]; text = T('snapped.close'); }
  if (at && text && text !== touch.text) navigator.vibrate?.(5);
  touch.at = at;
  touch.text = text;
  drawHover = at;
  drawOverlay();
}
// The finger moved: true while it's still settling (or aiming).
function touchMove(e) {
  if (touch.kind === 'aim') { aim(e.clientX, e.clientY); return true; }
  if (Math.hypot(e.clientX - touch.x, e.clientY - touch.y) < TAP) return true;
  const { kind, hit, x, y } = touch, from = { clientX: x, clientY: y, touch: true };
  touch = null;
  if (kind === 'stroke') { startStroke(hit); return false; }
  // A node first, selected or not (in Panels, with nodes everywhere, once
  // something is selected): the handles and curves by it only when the finger
  // is clearly on them. They show once a node or curve is selected, so a
  // first touch never takes them.
  const node = !multiMode && (settings.stage === 'draw' || sel.length) ? pickAt(x, y, true, { nodes: true }) : null;
  const hd = multiMode ? null : handleAt(x, y, 24), R = selectedAt(x, y);
  if (node && !(hd && hd.d < node.d - 12) && startDrag(from, node)) return false;
  if (hd && startHandleDrag(from, hd)) return false;
  // Adding to the selection: a drag draws a box round nodes.
  if (multiMode) band = { x0: x, y0: y, x1: x, y1: y, add: true };
  else if (!(R && startDrag(from, R))) orbit = { x, y, moved: 0 };
  return false;
}
function touchUp() {
  const { kind, x, y, hit, at, close } = touch;
  touch = null;
  if (kind === 'stroke') { startStroke(hit); return; } // ended with the rest
  if (kind === 'aim') {
    drawHover = null;
    if (close) finishDraw(true);
    else if (at) addDrawPoint(at);
    drawOverlay();
    return;
  }
  // Select: a second tap on the same spot adds a node to a line.
  const again = lastTap && performance.now() - lastTap.at < 350 && Math.hypot(x - lastTap.x, y - lastTap.y) < 24;
  lastTap = again ? null : { x, y, at: performance.now() };
  if (again && !multiMode) { addNodeAt(x, y, true); return; }
  const pick = pickSel(x, y, true);
  if (pick && multiMode) toggle(pick);
  else if (pick) select([refOf(design.net, pick.kind, pick.i)]);
  else if (!multiMode) { select([], true); announce(T('sel.none')); }
}
// Whatever one finger had begun is taken back (a second came down, or the
// browser took the touch).
function dropTouch() {
  touch = null;
  cancelStroke();
  cancelDrag();
  if (svgDrag && place) { Object.assign(place, svgDrag.start); svgDrag = null; svgChanged(); refreshFields(); }
  if (band) { band = null; view.setBand(null); }
  if (scribble) { scribble = null; pencilOverlay(); }
  if (pen) {
    // The pen's last node stays, as it was.
    if (drawPts.length && !pen.closing) drawPts[drawPts.length - 1].h = pen.before ?? null;
    pen = null;
  }
  drawHover = null;
  view.setOverlays(restOverlays());
}
canvas.addEventListener('pointerdown', (e) => {
  // A hand resting on the screen while a stylus draws does nothing.
  if (e.pointerType === 'touch' && [...pointers.values()].some((p) => p.type === 'pen')) return;
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
  canvas.focus({ preventScroll: true });
  lastDown = e.pointerType;
  if (pointers.size >= 2) {
    dropTouch();
    const [a, b] = [...pointers.values()];
    orbit = { pinch: pinchStart(a, b) };
    return;
  }
  if (e.pointerType === 'touch') { touchDown(e); return; }
  const selecting = settings.tool === 'select';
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
    // (Unless a node is nearer.)
    const hd = handleAt(e.clientX, e.clientY), nd = hd && pickAt(e.clientX, e.clientY, false, { nodes: true });
    if (hd && !(nd && nd.d <= hd.d) && startHandleDrag(e, hd)) return;
    const pick = pickSel(e.clientX, e.clientY);
    const add = e.ctrlKey || e.metaKey || e.shiftKey || multiMode;
    // Off everything with a mouse, or with Shift: a box selects the nodes
    // in it, as in a vector drawing app.
    if (!pick || (e.shiftKey && pick.kind === 'piece')) {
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
  if (tool === 'pencil') { pencilDown(e); return; }
  if (tool === 'svg') { if (!svgDown(e)) orbit = { x: e.clientX, y: e.clientY, moved: 0 }; return; }
  if (tool === 'look') { orbit = { x: e.clientX, y: e.clientY, moved: 0, look: true }; return; }
  if (tool === 'fill' || tool === 'open') {
    orbit = { x: e.clientX, y: e.clientY, moved: 0, tap: hit };
    return;
  }
  if (hit) startStroke(hit);
  else orbit = { x: e.clientX, y: e.clientY, moved: 0 };
});
canvas.addEventListener('pointermove', (e) => {
  const p = pointers.get(e.pointerId);
  if (!p && e.pointerType === 'touch') return;
  if (p) { p.x = e.clientX; p.y = e.clientY; }
  if (orbit?.done) return;
  if (orbit?.pinch) {
    const [a, b] = [...pointers.values()], m = pinchMove(orbit.pinch, a, b);
    if (!m) return;
    if (m.mode === 'turn') view.orbit(m.dx * 0.008, m.dy * 0.008);
    else { view.pan(m.dx, m.dy); view.zoomAt(orbit.pinch.x, orbit.pinch.y, 1 / m.scale); }
    view.setOverlays(restOverlays());
    return;
  }
  if (touch && touchMove(e)) return;
  if (orbit) {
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
  } else if (scribble) {
    pencilMove(e);
  } else if (svgDrag) {
    svgMove(e);
  } else if (drag) {
    moveDrag(e);
  } else if (stroke) {
    const hit = view.pickClient(e.clientX, e.clientY);
    if (hit) extendStroke(hit);
  } else if (e.pointerType !== 'touch') {
    if (settings.tool === 'draw') {
      drawHover = drawSnap(e.clientX, e.clientY, e.ctrlKey || e.metaKey);
      drawOverlay();
    } else if (settings.tool !== 'select' && settings.tool !== 'look') view.setOverlays(previewAt(view.pickClient(e.clientX, e.clientY)));
  }
});
const pointerEnd = (e) => {
  if (!pointers.delete(e.pointerId)) return;
  if (orbit?.pinch || orbit?.done) {
    // Fingers don't lift together: the one left does nothing until it's up,
    // and two left of three go on from where they are.
    if (!pointers.size) orbit = null;
    else if (pointers.size === 1) orbit = { done: true };
    else { const [a, b] = [...pointers.values()]; orbit = { pinch: { ...pinchStart(a, b), mode: orbit.pinch.mode } }; }
    return;
  }
  if (touch) touchUp();
  if (stroke) endStroke();
  if (pen) penUp();
  if (scribble) pencilUp(e);
  svgDrag = null;
  if (band) endBand();
  if (drag) {
    const moved = drag.moved;
    endDrag();
    if (!moved) announce(selText());
  }
  if (orbit && !orbit.pinch && orbit.moved < 4 && orbit.tap && settings.tool === 'fill') fillAt(orbit.tap);
  else if (orbit && !orbit.pinch && orbit.moved < 4 && orbit.tap && settings.tool === 'open') openAt(orbit.tap);
  if (orbit?.look && !orbit.pinch && orbit.moved < TAP) { lookAt(pieceAt(orbit.x, orbit.y)); cutHere(orbit.x, orbit.y); }
  if (!pointers.size) orbit = null;
};
canvas.addEventListener('pointerup', pointerEnd);
canvas.addEventListener('pointercancel', (e) => { if (pointers.has(e.pointerId) && !orbit?.pinch && !orbit?.done) { dropTouch(); orbit = null; } pointerEnd(e); });
canvas.addEventListener('pointerleave', (e) => {
  if (e.pointerType === 'touch' || stroke || drag || pen || scribble) return;
  if (settings.tool === 'draw') { drawHover = null; drawOverlay(); } else view.setOverlays(restOverlays());
});
canvas.addEventListener('dblclick', (e) => {
  // (Two quick taps some way apart count as one of these: touch has its own.)
  if (lastDown === 'touch') return;
  if (settings.tool === 'draw') finishDraw();
  else if (settings.tool === 'select') addNodeAt(e.clientX, e.clientY);
});
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
// The browser makes no gesture of its own out of a touch here: after a quick
// slide it took the next tap, on any button, as stopping a scroll.
canvas.addEventListener('touchmove', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
// No autoscroll or paste on a middle click: it pans.
canvas.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
canvas.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
canvas.addEventListener('wheel', (e) => { e.preventDefault(); view.zoom(Math.exp(e.deltaY * 0.0015)); }, { passive: false });

const centreOverlay = () => {
  if (settings.tool === 'select') showSelection();
  else if (settings.tool === 'draw') { drawHover = view.pickCentre(); drawOverlay(); } else view.setOverlays(previewAt(view.pickCentre()));
};
canvas.addEventListener('focus', () => { if (!pointers.size) { view.setFocusMark(true); centreOverlay(); } });
canvas.addEventListener('blur', () => { view.setFocusMark(false); view.setOverlays(restOverlays()); });

// Enter and Space use the tool at the centre mark of the view.
function useAtCentre(key, add = false) {
  const hit = view.pickCentre();
  const [cx, cy] = view.centreClient();
  if (settings.tool === 'select') {
    const pick = pickSel(cx, cy);
    if (pick && (add || multiMode)) toggle(pick);
    else select(pick ? [refOf(design.net, pick.kind, pick.i)] : []);
    return;
  }
  if (settings.tool === 'look') { lookAt(pieceAt(cx, cy)); cutHere(cx, cy); return; }
  if (settings.tool === 'draw') {
    if (key === 'Enter' && drawPts.length >= 2) finishDraw();
    else { const at = drawSnap(cx, cy); if (at) addDrawPoint(at); }
    return;
  }
  if (settings.tool === 'fill') { fillAt(hit); return; }
  if (settings.tool === 'open') { openAt(hit); return; }
  if (hit) { startStroke(hit); endStroke(); }
}

function toggleMagnet() {
  setMagnet(!settings.magnet);
  announce(T(settings.magnet ? 'magnetOn' : 'magnetOff'));
}

const sizeKey = (k, v, lo, hi, step) => Math.min(hi, Math.max(lo, v + (k === ']' ? step : -step)));

// A tool's key picks it, moving to its stage if this one doesn't have it.
function keyTool(e, k) {
  // (V is Select, or Turn in Export.)
  const keys = TOOLS.filter((n) => TOOL_KEYS[n] === k), tool = keys.find((n) => STAGE_TOOLS[settings.stage].includes(n)) || keys[0];
  if (!tool || e.shiftKey) return false;
  e.preventDefault();
  if (!STAGE_TOOLS[settings.stage].includes(tool)) setStage(STAGES.find((st) => STAGE_TOOLS[st].includes(tool)));
  pickTool(tool);
  if (tool !== 'svg') announce(T('toolNow', { tool: T(`tool.${settings.tool}`) }));
  return true;
}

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
  // Placing a drawing: these keys are its own.
  if (place && !onButton) {
    if (arrows[e.key]) {
      const [x, y] = arrows[e.key], [th, tt] = stepFrom(place.th, place.t, [x, y, e.shiftKey ? 10 : 2]);
      Object.assign(place, { th, t: Math.min(1, Math.max(0, tt)) });
    } else if (k === '[' || k === ']') place.size = sizeKey(k, place.size, 5, 1000, 5);
    else if (k === 'r') place.turn = angle(place.turn + (e.shiftKey ? -15 : 15));
    else if (k === 'x') place.flip = !place.flip;
    else if (e.key === 'Enter') { e.preventDefault(); placeSvg(); return; }
    else if (e.key === 'Escape') { e.preventDefault(); cancelSvg(); return; }
    else return keyTool(e, k);
    e.preventDefault();
    svgChanged();
    refreshFields();
    return;
  }
  const R = settings.tool === 'select' ? resolved() : [];
  const has = (kind) => R.some((r) => r.kind === kind), drawing = settings.stage === 'draw';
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
    else if (R.length) { select([], true); announce(T('sel.none')); } else return;
  } else if ((e.key === 'Delete' || e.key === 'Backspace') && !onButton) {
    if (settings.tool === 'draw' && drawPts.length) drawBackStep(); else if (R.length && drawing) deleteSel(); else return;
  } else if ((e.key === 'PageUp' || e.key === 'PageDown') && R.length && !onButton) {
    pushSel(e.key === 'PageUp' ? 1 : -1, e.shiftKey);
  } else if (onButton && (e.key === 'Enter' || e.key === ' ')) {
    return;
  } else if (k === 'h' && !e.shiftKey && settings.tool === 'stamp') {
    setHole(!settings.hole);
  } else if (keyTool(e, k)) {
    return;
  } else if (k === 'j' && drawing && has('node')) {
    mergeSel();
  } else if (k === 'n' && drawing && has('line')) {
    splitSel();
  } else if (k === 'u' && drawing && has('line')) {
    curveSel(e.shiftKey ? -1 : 1);
  } else if ((k === 's' || k === 'c') && e.shiftKey && drawing && has('node')) {
    nodeKindSel(k === 'c');
  } else if (k === 'r' && R.length) {
    relaxSel();
  } else if (/^[3-9]$/.test(k) && drawing) {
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
  } else if (k === 'l' && e.shiftKey && drawing && has('line')) {
    straightenSel();
  } else if (k === 'l') {
    settings.labels = !settings.labels;
    refreshFields(); save(); showLabels();
  } else if (k === 'q') {
    toggleMagnet();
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
setStage(settings.stage);
setShape();
showGaps();
showLoose();
refreshFields();
requestCompute();
