// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

import { initPage, guardStore } from '../../shared/page.js';
import { extendStrings, t } from '../../shared/i18n.js';
import { h } from '../../shared/dom.js';
import { icon } from '../../shared/icons.js';
import { openStore } from '../../shared/storage.js';
import { toast } from '../../shared/toast.js';
import { decodeHandoff } from '../../shared/handoff.js';
import { strings } from './strings.js';
import { IDENTITY, multiply, parseTransform, shapeToPath, flattenPath, applyMatrix } from './geometry.js';
import { EXAMPLE_SVG } from './example.js';
import { ROOT_STYLE, computeStyle, inkOf, parseCss } from './paint.js';
import { UNIT_MM, mmPerUnit } from './layout.js';

extendStrings(strings);

const TOOL_ID = 'svg-panels';
const name = t(`${TOOL_ID}.name`);
const { main } = initPage({ toolId: TOOL_ID, toolName: name, license: 'MIT', sourcePath: 'tools/svg-panels/' });

const GAPS = ['off', 'small', 'medium', 'large'];
const FILLS = ['varied', 'groups', 'plain'];
const OUTPUTS = ['drawing', 'sheets'];
const UNITS = ['mm', 'cm', 'in'];
const YESNO = ['yes', 'no'];
const MIXES = ['together', 'separate'];
// Sheet sizes are kept in millimetres and shown in the chosen unit.
const SHEET = { width: 300, height: 300, margin: 5, spacing: 2 };
const MAX_BYTES = 20 * 1024 * 1024;

// Saved: settings only. Drawings are never stored.
const store = openStore(TOOL_ID, { version: 1 });
const saving = await guardStore(store, name);
const saved = (saving && store.get('settings', {})) || {};
const positive = (v, d) => (typeof v === 'number' && v >= 0 && Number.isFinite(v) ? v : d);
const settings = {
  gap: GAPS.includes(saved.gap) ? saved.gap : 'small',
  fill: FILLS.includes(saved.fill) ? saved.fill : 'varied',
  output: OUTPUTS.includes(saved.output) ? saved.output : 'drawing',
  unit: UNITS.includes(saved.unit) ? saved.unit : 'mm',
  rotate: YESNO.includes(saved.rotate) ? saved.rotate : 'yes',
  mix: MIXES.includes(saved.mix) ? saved.mix : 'together',
  sheet: Object.fromEntries(Object.entries(SHEET).map(([key, d]) => [key, positive(saved.sheet && saved.sheet[key], d)])),
};
const save = () => { if (saving) store.set('settings', settings); };

// Elements -------------------------------------------------------------

const k = (key) => `${TOOL_ID}.${key}`;
const fileInput = h('input', { type: 'file', accept: '.svg,image/svg+xml', class: 'sr-only sp-file', tabindex: '-1', 'aria-hidden': 'true' });
const openBtn = h('button', { type: 'button', class: 'btn btn-primary sp-open', onclick: () => fileInput.click() }, icon('upload'), t(k('open')));
const exampleBtn = h('button', { type: 'button', class: 'btn', onclick: () => load(EXAMPLE_SVG, t(k('exampleFile'))) }, t(k('example')));
const clearBtn = h('button', { type: 'button', class: 'btn btn-link sp-clear', hidden: true, onclick: () => clearDrawing() }, t(k('clear')));
const status = h('p', { class: 'sp-status', role: 'status' });
const downloadBtn = h('button', { type: 'button', class: 'btn btn-primary sp-download', disabled: true, onclick: () => download() }, icon('download'), t(k('download')));
// Sheet mode: carry on searching for a better layout until stopped.
const keepBtn = h('button', { type: 'button', class: 'btn sp-keep', hidden: true, onclick: () => (keeping ? stopKeeping() : startKeeping()) }, t(k('keep')));
const progress = h('p', { class: 'sp-progress', id: 'sp-progress', hidden: true });
keepBtn.setAttribute('aria-describedby', 'sp-progress');

function seg(id, options, current, onPick) {
  const label = h('span', { class: 'sp-label', id: `sp-${id}-label` }, t(k(id)));
  const buttons = options.map((opt) => h('button', {
    type: 'button', class: 'seg-btn', 'data-value': opt, 'aria-pressed': String(opt === current),
    onclick: () => {
      for (const b of buttons) b.setAttribute('aria-pressed', String(b === buttonOf(opt)));
      onPick(opt);
    },
  }, t(k(`${id}.${opt}`))));
  const buttonOf = (opt) => buttons[options.indexOf(opt)];
  return h('div', { class: 'sp-field' }, label,
    h('div', { class: `seg sp-seg sp-seg-${options.length}`, role: 'group', 'aria-labelledby': `sp-${id}-label` }, buttons));
}

// Shows a value as chosen in a segmented control, without running its action.
function setSeg(field, value) {
  for (const b of field.querySelectorAll('.seg-btn')) b.setAttribute('aria-pressed', String(b.dataset.value === value));
}

const gapField = seg('gap', GAPS, settings.gap, (v) => { settings.gap = v; save(); run(); });
gapField.classList.add('sp-gap');
gapField.append(h('p', { class: 'sp-hint' }, t(k('gapHint'))));
const fillField = seg('fill', FILLS, settings.fill, (v) => { settings.fill = v; save(); run(); });
fillField.classList.add('sp-fill');

// Sheets: a size to lay the panels out on, such as a cutting mat.
const toUnit = (mm) => Number((mm / UNIT_MM[settings.unit]).toFixed(settings.unit === 'mm' ? 1 : 3));
const later = (() => { let timer; return (fn) => { clearTimeout(timer); timer = setTimeout(fn, 350); }; })();
function numberField(id, getMm, setMm, { min = 0 } = {}) {
  const input = h('input', { class: 'sp-input', id: `sp-${id}`, type: 'text', inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false' });
  const suffix = h('span', { class: 'sp-suffix', 'aria-hidden': 'true' });
  const field = h('div', { class: 'sp-num' },
    h('label', { class: 'sp-num-label', for: `sp-${id}` }, t(k(id))),
    h('div', { class: 'sp-control' }, input, suffix));
  const sync = () => {
    if (document.activeElement !== input) { const v = getMm(); input.value = v == null ? '' : String(toUnit(v)); }
    suffix.textContent = t(k(`unit.${settings.unit}`));
    input.setAttribute('aria-label', `${t(k(id))}, ${t(k(`unitName.${settings.unit}`))}`);
  };
  input.addEventListener('input', () => {
    const v = Number(input.value.replace(',', '.'));
    const ok = input.value.trim() !== '' && Number.isFinite(v) && v >= min && (min > 0 || v >= 0) && !(min > 0 && v === 0);
    input.setAttribute('aria-invalid', String(!ok));
    if (ok) { setMm(v * UNIT_MM[settings.unit]); later(() => { save(); run(); }); }
  });
  input.addEventListener('blur', sync);
  field.sync = sync;
  return field;
}
const setSheet = (key) => (mm) => { settings.sheet[key] = mm; };
const sheetFields = [
  numberField('sheetWidth', () => settings.sheet.width, setSheet('width'), { min: 1e-9 }),
  numberField('sheetHeight', () => settings.sheet.height, setSheet('height'), { min: 1e-9 }),
  numberField('margin', () => settings.sheet.margin, setSheet('margin')),
  numberField('spacing', () => settings.sheet.spacing, setSheet('spacing')),
];
// The drawing's real size: read from the file, or set here for this file.
const drawingWidthField = numberField('drawingWidth', () => (source && source.panelBox ? source.panelBox.width * scale() : null), (mm) => {
  if (source && source.panelBox && source.panelBox.width > 0) source.scale = mm / source.panelBox.width;
}, { min: 1e-9 });
const drawingHeightValue = h('output', { class: 'sp-readout', id: 'sp-drawingHeight', 'aria-live': 'polite' });
const drawingHeight = h('div', { class: 'sp-num' },
  h('label', { class: 'sp-num-label', for: 'sp-drawingHeight' }, t(k('drawingHeight'))), drawingHeightValue);
const unitField = seg('unit', UNITS, settings.unit, (v) => { settings.unit = v; save(); syncSheetFields(); renderCut(); });
const rotateField = seg('rotate', YESNO, settings.rotate, (v) => { settings.rotate = v; save(); run(); });
const mixField = seg('mix', MIXES, settings.mix, (v) => { settings.mix = v; save(); run(); });
mixField.append(h('p', { class: 'sp-hint' }, t(k('mixHint'))));
const sheetsBox = h('div', { class: 'sp-sheets' },
  h('p', { class: 'sp-hint' }, t(k('sheetsHint'))),
  h('div', { class: 'sp-num-grid' }, sheetFields),
  h('div', { class: 'sp-pair' }, unitField, rotateField),
  mixField,
  h('div', { class: 'sp-num-grid' }, drawingWidthField, drawingHeight));
const outputField = seg('output', OUTPUTS, settings.output, (v) => { settings.output = v; save(); syncSheetFields(); run(); });
outputField.classList.add('sp-output');
outputField.append(sheetsBox);
const scale = () => (source && source.scale) || (source ? mmPerUnit(source.frame) : 1);
function syncSheetFields() {
  sheetsBox.hidden = settings.output !== 'sheets';
  for (const f of [...sheetFields, drawingWidthField]) f.sync();
  const box = source && source.panelBox;
  drawingHeightValue.textContent = box ? `${toUnit(box.height * scale())} ${t(k(`unit.${settings.unit}`))}` : '';
}

// Preview: the drawing as opened, the panels to paint in colours, and the
// result one colour at a time for cutting.
const SVGNS = 'http://www.w3.org/2000/svg';
const NO_COLOUR = '#d9d9d9';
const SWATCHES = ['#d1495b', '#2e86c1', '#edae49', '#3c9d5d', '#8d5fd3', '#e07bb0', '#2bb3a8', '#a0673a', '#6c7a89', '#c9c94a'];

const drawingImg = h('img', { class: 'sp-img', alt: t(k('drawingAlt')) });
const drawingPane = h('div', { class: 'sp-pane', 'data-pane': 'drawing' }, h('div', { class: 'sp-frame' }, drawingImg));

// Colours: a palette, and the panels in their original places to paint.
const palette = h('div', { class: 'sp-palette', role: 'group', 'aria-label': t(k('palette')) });
const shadeInput = h('input', { type: 'color', class: 'sp-shade', id: 'sp-shade' });
const shadeLabel = h('label', { class: 'sp-shade-label', for: 'sp-shade' });
const removeBtn = h('button', { type: 'button', class: 'btn btn-link sp-remove' });
const groupTools = h('div', { class: 'sp-group-tools' }, shadeLabel, shadeInput, removeBtn);
const paintSvg = document.createElementNS(SVGNS, 'svg');
paintSvg.setAttribute('class', 'sp-paint');
paintSvg.setAttribute('role', 'group');
paintSvg.setAttribute('aria-label', t(k('paintLabel')));
const coloursPane = h('div', { class: 'sp-pane', 'data-pane': 'colours' },
  palette, groupTools, h('div', { class: 'sp-frame' }, paintSvg), h('p', { class: 'sp-hint' }, t(k('paintHint'))));

// Cutting: one colour at a time.
const prevBtn = h('button', { type: 'button', class: 'btn sp-step', 'aria-label': t(k('prevColour')), onclick: () => step(-1) }, '‹');
const nextBtn = h('button', { type: 'button', class: 'btn sp-step', 'aria-label': t(k('nextColour')), onclick: () => step(1) }, '›');
const stepSwatch = h('span', { class: 'sp-swatch', 'aria-hidden': 'true' });
const stepText = h('span', {});
const stepLabel = h('p', { class: 'sp-step-label', 'aria-live': 'polite' }, stepSwatch, stepText);
const cutImg = h('img', { class: 'sp-img', alt: '' });
const overviewImg = h('img', { class: 'sp-img', alt: '' });
const overviewFrame = h('div', { class: 'sp-frame sp-overview' }, overviewImg);
const cutSummary = h('ul', { class: 'sp-summary' });
const cutDownload = h('button', { type: 'button', class: 'btn sp-cut-download', onclick: () => downloadGroup() }, icon('download'), h('span', {}));
const cutPane = h('div', { class: 'sp-pane', 'data-pane': 'cut' },
  h('div', { class: 'sp-stepper' }, prevBtn, stepLabel, nextBtn),
  overviewFrame, h('div', { class: 'sp-frame' }, cutImg), cutSummary, cutDownload);

const empty = h('p', { class: 'sp-empty' }, t(k('drop')));
const panes = h('div', { class: 'sp-panes', 'data-show': 'cut', hidden: true }, drawingPane, coloursPane, cutPane);
const viewField = seg('view', ['drawing', 'colours', 'cut'], 'cut', (v) => { panes.dataset.show = v; if (v !== 'colours') flush(); });
viewField.classList.add('sp-view-toggle');
viewField.hidden = true;
const view = h('section', { class: 'sp-view', 'aria-label': t(k('preview')) }, viewField, empty, panes);

main.append(
  h('h1', { class: 'tool-title' }, name),
  h('p', { class: 'sp-intro' }, t(k('intro'))),
  h('div', { class: 'sp-layout' },
    h('div', { class: 'sp-actions' }, openBtn, exampleBtn, clearBtn, fileInput),
    view,
    h('div', { class: 'sp-result' }, status, downloadBtn, keepBtn, progress),
    gapField, fillField, outputField,
    h('details', { class: 'sp-method' }, h('summary', {}, t(k('methodTitle'))), h('p', {}, t(k('method'))))),
);

// Loading --------------------------------------------------------------

let source = null; // { items, frame, file, text }
let result = null; // { svg, file }
let jobId = 0;
let sourceCount = 0;
const urls = { drawing: null, cut: null, overview: null };

function show(img, which, text) {
  if (urls[which]) URL.revokeObjectURL(urls[which]);
  urls[which] = text ? URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' })) : null;
  if (urls[which]) img.src = urls[which]; else img.removeAttribute('src');
}

function setStatus(key, vars = {}) { status.textContent = t(k(`status.${key}`), vars); status.dataset.state = key; }

fileInput.addEventListener('change', async () => {
  const file = fileInput.files && fileInput.files[0];
  fileInput.value = '';
  if (file) await loadFile(file);
});

async function loadFile(file) {
  if (file.size > MAX_BYTES) { fail('tooBig', file.name); return; }
  let text;
  try { text = await file.text(); } catch { fail('notSvg', file.name); return; }
  load(text, file.name);
}

function fail(key, file) {
  downloadWhenDone = false;
  endKeeping();
  keepBtn.hidden = true; progress.hidden = true;
  source = null; result = null; groupsOut = [];
  renderCut(); syncSheetFields();
  downloadBtn.disabled = true;
  panes.hidden = true; viewField.hidden = true; empty.hidden = false;
  show(drawingImg, 'drawing', null);
  setStatus(key, { file });
}

// The latest drawing is kept in this browser, so a reload brings it back, until cleared.
function keepDrawing(text, file) {
  if (!saving) return;
  if (!store.set('drawing', { text, file })) { store.remove('drawing'); toast(t(k('notKept'))); }
}

function clearDrawing() {
  savePaintNow();
  if (keeping) stopKeeping();
  keepBtn.hidden = true; progress.hidden = true;
  if (saving) store.remove('drawing');
  source = null; result = null; groupsOut = [];
  paint = { groups: [], of: [], selected: 0 };
  renderCut(); syncSheetFields();
  downloadBtn.disabled = true;
  panes.hidden = true; viewField.hidden = true; empty.hidden = false; clearBtn.hidden = true;
  show(drawingImg, 'drawing', null);
  status.textContent = ''; delete status.dataset.state;
  toast(t(k('cleared')));
  openBtn.focus();
}

function load(text, file, { restoring = false } = {}) {
  savePaintNow();
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const root = doc.documentElement;
  if (doc.getElementsByTagName('parsererror').length || !root || root.localName !== 'svg') { fail('notSvg', file); return; }
  const items = collect(root, doc);
  if (!items.length) { fail('noShapes', file); return; }
  const frame = {};
  for (const a of ['viewBox', 'width', 'height']) { const v = root.getAttribute(a); if (v) frame[a] = v; }
  source = { id: ++sourceCount, hash: hashText(text), items, frame, file, doc, root, scale: null, panelBox: null, framed: false };
  paint = { groups: [], of: [], selected: 0 };
  cutIndex = 0;
  downloadWhenDone = false;
  show(drawingImg, 'drawing', text);
  empty.hidden = true; panes.hidden = false; viewField.hidden = false; clearBtn.hidden = false;
  if (!restoring) keepDrawing(text, file);
  run();
}

// FNV-1a, to recognise a drawing opened again (for its saved colours).
function hashText(text) {
  let x = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { x ^= text.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0; }
  return `${x.toString(36)}-${text.length.toString(36)}`;
}

// Shapes with their transforms and paint, in the root's coordinate system.
// Only ink counts: shapes with no visible stroke or fill are left out.
const SHAPES = new Set(['path', 'line', 'polyline', 'polygon', 'rect', 'circle', 'ellipse']);
const CONTAINERS = new Set(['g', 'a', 'switch', 'svg']);
function collect(root, doc) {
  const items = [];
  const rules = parseCss([...doc.getElementsByTagName('style')].map((el) => el.textContent).join('\n'));
  // A symbol only draws through a use element that points at it.
  const walk = (el, m, parent, depth, isRoot, viaUse) => {
    if (depth > 64) return;
    const style = computeStyle(el, parent, rules);
    if (style.display === 'none') return;
    const tag = el.localName;
    const own = isRoot ? m : multiply(m, parseTransform(el.getAttribute('transform')));
    if (SHAPES.has(tag)) {
      const d = tag === 'path' ? el.getAttribute('d') : shapeToPath(tag, (a) => el.getAttribute(a));
      const { stroke, fill } = inkOf(style);
      // A colour for the panel inside (lamp panels hands one over this way).
      const hint = (el.getAttribute('data-colour') || '').toLowerCase();
      if (d && (stroke || fill)) items.push({ d, m: own, stroke, fill, colour: /^#[0-9a-f]{6}$/.test(hint) ? hint : null });
    } else if (tag === 'use') {
      const ref = (el.getAttribute('href') || el.getAttribute('xlink:href') || '').replace(/^#/, '');
      const target = ref && doc.getElementById(ref);
      const x = parseFloat(el.getAttribute('x')) || 0, y = parseFloat(el.getAttribute('y')) || 0;
      if (target && !target.contains(el)) walk(target, multiply(own, [1, 0, 0, 1, x, y]), style, depth + 1, false, true);
    } else if (CONTAINERS.has(tag) || (tag === 'symbol' && viaUse)) {
      for (const child of el.children) walk(child, own, style, depth + 1, false, false);
    }
  };
  walk(root, IDENTITY, ROOT_STYLE, 0, true, false);
  return items;
}

// Processing -----------------------------------------------------------

// A new job while one is running replaces the worker, so changes never queue
// up behind a layout that is no longer wanted.
let worker = null;
let busy = false;
function startWorker() {
  if (worker) worker.terminate();
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.addEventListener('message', onResult);
}
function onResult({ data }) {
  if (data.id !== jobId || !source) return;
  // Once stopped, what the search was still finishing is left out: the layout shown stays.
  if (!keeping && (data.improved || data.done || (data.count == null && !data.error))) return;
  if (data.progress) showProgress(data.progress);
  if (data.done) { endKeeping(data.exhausted ? 'exhausted' : 'stopped'); return; }
  if (data.count == null && !data.error) return;
  if (!keeping) busy = false;
  main.setAttribute('aria-busy', 'false');
  if (data.error) { endKeeping(); fail('failed', source.file); return; }
  const { file } = source;
  if (!source.framed && data.inkBox) showWholeDrawing(data.inkBox);
  source.panelBox = data.panelBox;
  syncSheetFields();
  // Panels only change with the drawing or the gap: the same panels again
  // (from a restarted worker) leave the colouring as it is.
  if (data.shapes && shapesKey !== `${source.id}|${settings.gap}`) setShapes(data.shapes);
  if (!data.count) {
    result = null; groupsOut = []; downloadBtn.disabled = true; downloadWhenDone = false;
    renderCut();
    setStatus('none', { file });
    return;
  }
  const base = file.replace(/\.svg$/i, '') || 'drawing';
  const sheets = settings.output === 'sheets';
  result = { svg: data.svg, file: `${base}-${sheets ? 'sheets' : 'panels'}.svg`, base };
  groupsOut = data.groups;
  renderCut();
  keepBtn.hidden = !sheets;
  progress.hidden = !sheets;
  const each = groupsOut.filter((g) => g.id !== 'all');
  const colours = each.filter((g) => g.id).length;
  if (sheets) {
    // With colours, the All colours step has the totals (shared sheets count once).
    const all = groupsOut.find((g) => g.id === 'all');
    const n = all ? all.sheetCount : each.reduce((s, g) => s + g.sheets.length, 0);
    const tooLarge = all ? all.tooLarge : each.reduce((s, g) => s + g.tooLarge, 0);
    const key = tooLarge ? (n === 1 ? 'someOneSheet' : 'someSheets') : n === 1 ? 'oneSheet' : 'sheets';
    setStatus(key, { count: data.count, placed: data.count - tooLarge, sheets: n, file });
  } else {
    setStatus(data.count === 1 ? 'one' : 'done', { count: data.count, file });
  }
  if (colours) status.textContent += ` ${t(k(colours === 1 ? 'status.oneColour' : 'status.colours'), { colours })}`;
  if (data.improved) status.textContent += ` ${t(k('status.better'))}`;
  downloadBtn.disabled = false;
  if (downloadWhenDone) { downloadWhenDone = false; download(); }
}

// Keep optimising ----------------------------------------------------------

let keeping = false;
function showProgress({ attempts, sheets, use }) {
  const separate = settings.mix === 'separate' && paint.groups.length;
  const key = separate ? 'progressColours' : sheets === 1 ? 'progressOne' : 'progress';
  progress.textContent = t(k(key), { attempts, sheets, use: Math.round(use * 100) });
}
function startKeeping() {
  if (!worker || !source || busy) return;
  keeping = true;
  busy = true;
  keepBtn.textContent = t(k('stopKeep'));
  setStatus('keeping');
  worker.postMessage({ keep: jobId });
}
function stopKeeping() {
  if (!keeping) return;
  worker.postMessage({ stop: jobId });
  endKeeping('stopped');
}
// Back to the normal state; reason: a status to announce, if any.
function endKeeping(reason) {
  if (!keeping) return;
  keeping = false;
  busy = false;
  keepBtn.textContent = t(k('keep'));
  if (reason) setStatus(reason);
}

// The drawing preview shows everything drawn, also outside the file's own drawing area.
function showWholeDrawing(box) {
  source.framed = true;
  const pad = Math.max(box.width, box.height) * 0.01;
  const root = source.root.cloneNode(true);
  root.setAttribute('viewBox', [box.x - pad, box.y - pad, box.width + 2 * pad, box.height + 2 * pad].join(' '));
  root.removeAttribute('width');
  root.removeAttribute('height');
  show(drawingImg, 'drawing', new XMLSerializer().serializeToString(root));
}

// Colours ------------------------------------------------------------------

// paint: { groups: ['#hex', ...] (colour n is groups[n - 1]), of: [colour per panel, 0 for none], selected }
let paint = { groups: [], of: [], selected: 0 };
let paths = [];
let shapesKey = null; // source id and gap the painted panels were made with
const colourName = (n) => (n ? t(k('colourN'), { n }) : t(k('noColour')));
const shadeOf = (n) => (n ? paint.groups[n - 1] : NO_COLOUR);
const paintKey = () => `${source.hash}|${settings.gap}`;

function setShapes({ viewBox, paths: ds }) {
  shapesKey = `${source.id}|${settings.gap}`;
  paintSvg.setAttribute('viewBox', viewBox);
  paintSvg.replaceChildren();
  paths = ds.map((d, i) => {
    const p = document.createElementNS(SVGNS, 'path');
    p.setAttribute('d', d);
    p.setAttribute('fill-rule', 'evenodd');
    p.setAttribute('tabindex', '0');
    p.setAttribute('role', 'button');
    p.dataset.i = String(i);
    paintSvg.append(p);
    return p;
  });
  // Colours saved for this drawing, if any.
  const savedPaint = saving ? store.get('colours', {})[paintKey()] : null;
  paint = savedPaint && Array.isArray(savedPaint.of) && savedPaint.of.length === ds.length && Array.isArray(savedPaint.groups)
    ? { groups: savedPaint.groups.filter((c) => /^#[0-9a-f]{6}$/i.test(c)), of: savedPaint.of.map((n) => (Number.isInteger(n) && n >= 0 && n <= savedPaint.groups.length ? n : 0)), selected: savedPaint.groups.length ? 1 : 0 }
    : hintedPaint(ds);
  renderPaint();
  // The result so far was made before these colours were known.
  if (paint.groups.length) later(run);
}

// Colours the drawing itself asks for (data-colour on a shape): each panel
// takes the colour of the shape it lies inside, one colour group per
// colour, in the order they first come.
function hintedPaint(ds) {
  const none = { groups: [], of: ds.map(() => 0), selected: 0 };
  const hinted = source.items.filter((it) => it.colour);
  if (!hinted.length) return none;
  const rings = ds.map((d) => flattenPath(d, 0.01).map((l) => l.pts));
  const boxes = rings.map((R) => boundsOfFlat(R[0] || []));
  const groups = [], of = ds.map(() => 0);
  for (const it of hinted) {
    const ring = flattenPath(it.d, 0.01).map((l) => applyMatrix(l.pts, it.m))[0];
    const p = ring && pointInside(ring);
    if (!p) continue;
    const i = rings.findIndex((R, k) => !of[k] && p[0] >= boxes[k].minX && p[0] <= boxes[k].maxX && p[1] >= boxes[k].minY && p[1] <= boxes[k].maxY && insideRings(R, p));
    if (i < 0) continue;
    let g = groups.indexOf(it.colour);
    if (g < 0) { groups.push(it.colour); g = groups.length - 1; }
    of[i] = g + 1;
  }
  if (!groups.length) return none;
  if (settings.fill !== 'groups') { settings.fill = 'groups'; save(); setSeg(fillField, 'groups'); }
  return { groups, of, selected: 1 };
}
function boundsOfFlat(pts) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < pts.length; i += 2) { minX = Math.min(minX, pts[i]); maxX = Math.max(maxX, pts[i]); minY = Math.min(minY, pts[i + 1]); maxY = Math.max(maxY, pts[i + 1]); }
  return { minX, minY, maxX, maxY };
}
// Even-odd, over every ring of a panel (its holes too).
function insideRings(R, [x, y]) {
  let inside = false;
  for (const pts of R) for (let i = 0, n = pts.length / 2, j = n - 1; i < n; j = i++) {
    const xi = pts[i * 2], yi = pts[i * 2 + 1], xj = pts[j * 2], yj = pts[j * 2 + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// A point well inside a closed outline: across its middle, halfway through
// its widest span.
function pointInside(pts) {
  const b = boundsOfFlat(pts), y = (b.minY + b.maxY) / 2, xs = [];
  for (let i = 0, n = pts.length / 2, j = n - 1; i < n; j = i++) {
    const xi = pts[i * 2], yi = pts[i * 2 + 1], xj = pts[j * 2], yj = pts[j * 2 + 1];
    if (yi > y !== yj > y) xs.push(((xj - xi) * (y - yi)) / (yj - yi) + xi);
  }
  xs.sort((a, c) => a - c);
  let best = null;
  for (let i = 0; i + 1 < xs.length; i += 2) if (!best || xs[i + 1] - xs[i] > best[1] - best[0]) best = [xs[i], xs[i + 1]];
  return best ? [(best[0] + best[1]) / 2, y] : null;
}

function renderPaint() {
  paths.forEach((p, i) => {
    const n = paint.of[i];
    p.setAttribute('fill', shadeOf(n));
    p.setAttribute('aria-label', t(k('panelLabel'), { n: i + 1, colour: colourName(n) }));
  });
  const counts = paint.groups.map((_, g) => paint.of.filter((n) => n === g + 1).length);
  const swatch = (n, label) => {
    const sw = h('span', { class: 'sp-swatch', 'aria-hidden': 'true' });
    sw.style.backgroundColor = shadeOf(n);
    return h('button', { type: 'button', class: 'sp-colour', 'aria-pressed': String(paint.selected === n), onclick: () => { paint.selected = n; renderPaint(); } }, sw, label);
  };
  palette.replaceChildren(
    ...paint.groups.map((_, g) => swatch(g + 1, h('span', {}, String(g + 1), h('span', { class: 'sp-count' }, ` · ${counts[g]}`)))),
    swatch(0, h('span', {}, t(k('noColourShort')))),
    h('button', { type: 'button', class: 'sp-colour sp-add', onclick: addColour }, t(k('addColour'))),
  );
  for (const [g, b] of [...palette.querySelectorAll('.sp-colour:not(.sp-add)')].entries()) {
    const n = g < paint.groups.length ? g + 1 : 0;
    if (n) b.setAttribute('aria-label', t(k('colourCount'), { n, count: counts[n - 1] }));
    else b.title = t(k('noColourPick'));
  }
  groupTools.hidden = !paint.selected;
  if (paint.selected) {
    shadeInput.value = paint.groups[paint.selected - 1];
    shadeLabel.textContent = t(k('shade'), { n: paint.selected });
    removeBtn.textContent = t(k('removeColour'), { n: paint.selected });
  }
}

function addColour() {
  paint.groups.push(SWATCHES[paint.groups.length % SWATCHES.length]);
  paint.selected = paint.groups.length;
  if (settings.fill !== 'groups') { settings.fill = 'groups'; save(); setSeg(fillField, 'groups'); }
  changed();
}

function setPanel(i) {
  if (!paint.groups.length) addColour();
  const n = paint.selected;
  paint.of[i] = paint.of[i] === n ? 0 : n;
  changed();
  paths[i].focus();
}

// Saved shortly after colouring, and at once when the colouring is left
// (another view, another drawing, the page closing).
let saveTimer = null;
function savePaint() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(savePaintNow, 400);
}
function savePaintNow() {
  if (saveTimer == null) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!saving || !source) return;
  const all = store.get('colours', {});
  all[paintKey()] = { groups: paint.groups, of: paint.of, t: Date.now() };
  // Keep the ten most recent drawings.
  const keys = Object.keys(all).sort((a, b) => (all[b].t || 0) - (all[a].t || 0));
  for (const key of keys.slice(10)) delete all[key];
  store.set('colours', all);
}
addEventListener('pagehide', savePaintNow);

// While colouring, the result waits until the Colours view is left (or the
// download is asked for), so a recalculation never interrupts the colouring.
let colouredSinceRun = false;
function changed() {
  renderPaint();
  savePaint();
  if (panes.dataset.show === 'colours') colouredSinceRun = true;
  else later(run);
}
function flush() { savePaintNow(); if (colouredSinceRun) run(); }

paintSvg.addEventListener('click', (e) => { const p = e.target.closest('path'); if (p) setPanel(Number(p.dataset.i)); });
paintSvg.addEventListener('keydown', (e) => {
  const p = e.target.closest('path');
  if (p && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setPanel(Number(p.dataset.i)); }
});
shadeInput.addEventListener('input', () => { if (paint.selected) { paint.groups[paint.selected - 1] = shadeInput.value; changed(); } });
removeBtn.addEventListener('click', () => {
  const n = paint.selected;
  if (!n) return;
  paint.groups.splice(n - 1, 1);
  paint.of = paint.of.map((m) => (m === n ? 0 : m > n ? m - 1 : m));
  paint.selected = Math.min(n, paint.groups.length);
  changed();
  toast(t(k('removed'), { n }));
});

// Cutting ------------------------------------------------------------------

let groupsOut = [];
let cutIndex = 0;
function step(d) { cutIndex = Math.max(0, Math.min(groupsOut.length - 1, cutIndex + d)); renderCut(); }

function renderCut() {
  cutIndex = Math.max(0, Math.min(groupsOut.length - 1, cutIndex));
  const g = groupsOut[cutIndex];
  const coloured = groupsOut.some((x) => x.id);
  const all = g && g.id === 'all';
  prevBtn.disabled = cutIndex <= 0;
  nextBtn.disabled = cutIndex >= groupsOut.length - 1;
  cutSummary.replaceChildren();
  if (!g) { stepText.textContent = ''; show(cutImg, 'cut', null); show(overviewImg, 'overview', null); overviewFrame.hidden = true; cutDownload.hidden = true; return; }
  stepSwatch.hidden = !coloured || all;
  stepSwatch.style.backgroundColor = g.id && !all ? shadeOf(g.id) : NO_COLOUR;
  const what = all ? t(k('allColours')) : coloured ? colourName(g.id) : t(k('allPanels'));
  const sheets = g.sheets ? g.sheets.length : g.sheetCount || 0;
  const labelKey = !sheets ? 'stepLabel' : sheets === 1 ? 'stepLabelOneSheet' : 'stepLabelSheets';
  stepText.textContent = t(k(labelKey), { what, count: g.count, sheets, n: cutIndex + 1, of: groupsOut.length });
  show(cutImg, 'cut', g.preview);
  cutImg.alt = t(k(sheets ? 'cutSheetsAlt' : 'cutAlt'), { what, count: g.count, sheets });
  // Sheet mode: where these panels sit in the drawing, numbered by sheet when split.
  overviewFrame.hidden = !g.overview;
  show(overviewImg, 'overview', g.overview);
  overviewImg.alt = !g.overview ? '' : all ? t(k('overviewAllAlt'), { sheets }) : t(k(sheets > 1 ? 'overviewSplitAlt' : 'overviewAlt'), { what, sheets });
  cutDownload.hidden = !coloured || all;
  cutDownload.lastChild.textContent = t(k('downloadColour'), { what });
  if (g.sheets) {
    const unit = t(k(`unit.${settings.unit}`));
    g.sheets.forEach((s, i) => {
      const key = s.shared ? 'sheet.shared' : !s.moved ? 'sheet.kept' : s.moved === s.count ? 'sheet.packed' : 'sheet.mixed';
      cutSummary.append(h('li', {}, t(k(key), { n: s.n || i + 1, count: s.count, moved: s.moved, w: toUnit(s.used.width), h: toUnit(s.used.height), unit })));
    });
    if (g.tooLarge) cutSummary.append(h('li', { class: 'sp-warn' }, t(k('status.tooLarge'), { count: g.tooLarge })));
    if (!g.sheets.length && !g.tooLarge) cutSummary.append(h('li', { class: 'sp-warn' }, t(k('status.badSheet'))));
  }
}

function run() {
  if (!source) return;
  colouredSinceRun = false;
  // A change of settings stops any search still going (the worker is replaced).
  const restart = busy || keeping;
  endKeeping();
  keepBtn.hidden = true;
  progress.hidden = true;
  progress.textContent = '';
  jobId++;
  downloadBtn.disabled = true;
  main.setAttribute('aria-busy', 'true');
  setStatus(settings.output === 'sheets' ? 'laying' : 'working');
  const { width, height, margin, spacing } = settings.sheet;
  const sheet = settings.output === 'sheets' ? { width, height, margin, spacing, rotate: settings.rotate === 'yes', scale: scale(), mix: settings.mix } : null;
  const colours = { of: paint.of, groups: paint.groups.map((colour, g) => ({ id: g + 1, colour })) };
  if (!worker || restart) startWorker();
  busy = true;
  worker.postMessage({ id: jobId, sourceId: source.id, items: source.items, frame: source.frame, gap: settings.gap, fill: settings.fill, sheet, colours, labels: { sheet: t(k('sheetLabel')) } });
}

function saveFile(svg, file) {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  const a = h('a', { href: url, download: file, class: 'sr-only' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(t(k('downloaded'), { file }));
}

let downloadWhenDone = false;
function download() {
  if (colouredSinceRun) { downloadWhenDone = true; run(); return; }
  if (result) saveFile(result.svg, result.file);
}

function downloadGroup() {
  const g = groupsOut[cutIndex];
  if (!g || !result) return;
  saveFile(g.svg, `${result.base}-${settings.output === 'sheets' ? 'sheets-' : ''}${g.id ? `colour-${g.id}` : 'no-colour'}.svg`);
}

// Drag and drop onto the preview area.
view.addEventListener('dragover', (e) => { e.preventDefault(); view.classList.add('sp-dragging'); });
view.addEventListener('dragleave', (e) => { if (!view.contains(e.relatedTarget)) view.classList.remove('sp-dragging'); });
view.addEventListener('drop', (e) => {
  e.preventDefault();
  view.classList.remove('sp-dragging');
  const file = e.dataTransfer && e.dataTransfer.files[0];
  if (file) loadFile(file);
});

syncSheetFields();

// A drawing handed over in the link (from another tool, such as lamp
// panels) opens as if it were a file opened here; the link is then cleared,
// so a reload doesn't open it again. Otherwise the drawing kept from last
// time reopens.
const handing = /^#svg=/.test(location.hash);
const handed = handing ? await decodeHandoff(location.hash, 'svg', MAX_BYTES) : null;
if (handing) history.replaceState(null, '', location.pathname + location.search);
if (handed) load(handed, t(k('linkFile')));
else if (handing) fail('badLink', '');
else {
  const kept = saving ? store.get('drawing', null) : null;
  if (kept && typeof kept.text === 'string' && kept.text) load(kept.text, typeof kept.file === 'string' ? kept.file : t(k('exampleFile')), { restoring: true });
}
