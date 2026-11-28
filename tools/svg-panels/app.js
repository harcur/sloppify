// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

import { initPage, guardStore } from '../../shared/page.js';
import { extendStrings, t } from '../../shared/i18n.js';
import { h } from '../../shared/dom.js';
import { icon } from '../../shared/icons.js';
import { openStore } from '../../shared/storage.js';
import { toast } from '../../shared/toast.js';
import { strings } from './strings.js';
import { IDENTITY, multiply, parseTransform, shapeToPath } from './geometry.js';
import { EXAMPLE_SVG } from './example.js';
import { ROOT_STYLE, computeStyle, inkOf, parseCss } from './paint.js';
import { UNIT_MM, mmPerUnit } from './layout.js';

extendStrings(strings);

const TOOL_ID = 'svg-panels';
const name = t(`${TOOL_ID}.name`);
const { main } = initPage({ toolId: TOOL_ID, toolName: name, license: 'MIT', sourcePath: 'tools/svg-panels/' });

const GAPS = ['off', 'small', 'medium', 'large'];
const FILLS = ['varied', 'plain'];
const OUTPUTS = ['drawing', 'sheets'];
const UNITS = ['mm', 'cm', 'in'];
const YESNO = ['yes', 'no'];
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
  sheet: Object.fromEntries(Object.entries(SHEET).map(([key, d]) => [key, positive(saved.sheet && saved.sheet[key], d)])),
};
const save = () => { if (saving) store.set('settings', settings); };

// Elements -------------------------------------------------------------

const k = (key) => `${TOOL_ID}.${key}`;
const fileInput = h('input', { type: 'file', accept: '.svg,image/svg+xml', class: 'sr-only sp-file', tabindex: '-1', 'aria-hidden': 'true' });
const openBtn = h('button', { type: 'button', class: 'btn btn-primary sp-open', onclick: () => fileInput.click() }, icon('upload'), t(k('open')));
const exampleBtn = h('button', { type: 'button', class: 'btn', onclick: () => load(EXAMPLE_SVG, t(k('exampleFile'))) }, t(k('example')));
const status = h('p', { class: 'sp-status', role: 'status' });
const downloadBtn = h('button', { type: 'button', class: 'btn btn-primary sp-download', disabled: true, onclick: download }, icon('download'), t(k('download')));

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
const unitField = seg('unit', UNITS, settings.unit, (v) => { settings.unit = v; save(); syncSheetFields(); renderSummary(); });
const rotateField = seg('rotate', YESNO, settings.rotate, (v) => { settings.rotate = v; save(); run(); });
const summary = h('ul', { class: 'sp-summary' });
const sheetsBox = h('div', { class: 'sp-sheets' },
  h('p', { class: 'sp-hint' }, t(k('sheetsHint'))),
  h('div', { class: 'sp-num-grid' }, sheetFields),
  h('div', { class: 'sp-pair' }, unitField, rotateField),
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

const drawingImg = h('img', { class: 'sp-img', alt: t(k('drawingAlt')) });
const panelsImg = h('img', { class: 'sp-img', alt: '' });
const figure = (img, caption, which) => h('figure', { class: 'sp-figure', 'data-which': which },
  caption, h('div', { class: 'sp-frame' }, img));
const panelsCaption = h('figcaption', { class: 'sp-caption' }, t(k('panels')));
const drawingFig = figure(drawingImg, h('figcaption', { class: 'sp-caption' }, t(k('drawing'))), 'drawing');
const panelsFig = figure(panelsImg, panelsCaption, 'panels');
const empty = h('p', { class: 'sp-empty' }, t(k('drop')));
const previews = h('div', { class: 'sp-previews', 'data-show': 'panels', hidden: true }, drawingFig, panelsFig);
const viewField = seg('view', ['drawing', 'panels'], 'panels', (v) => { previews.dataset.show = v; });
viewField.classList.add('sp-view-toggle');
const panelsToggle = viewField.querySelector('[data-value="panels"]');
viewField.hidden = true;
const view = h('section', { class: 'sp-view', 'aria-label': t(k('preview')) }, viewField, empty, previews);

main.append(
  h('h1', { class: 'tool-title' }, name),
  h('p', { class: 'sp-intro' }, t(k('intro'))),
  h('div', { class: 'sp-layout' },
    h('div', { class: 'sp-actions' }, openBtn, exampleBtn, fileInput),
    view,
    h('div', { class: 'sp-result' }, status, downloadBtn),
    summary,
    gapField, fillField, outputField,
    h('details', { class: 'sp-method' }, h('summary', {}, t(k('methodTitle'))), h('p', {}, t(k('method'))))),
);

// Loading --------------------------------------------------------------

let source = null; // { items, frame, file, text }
let result = null; // { svg, file }
let jobId = 0;
let sourceCount = 0;
const urls = { drawing: null, panels: null };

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
  source = null; result = null; lastSheets = null;
  renderSummary(); syncSheetFields();
  downloadBtn.disabled = true;
  previews.hidden = true; viewField.hidden = true; empty.hidden = false;
  show(drawingImg, 'drawing', null); show(panelsImg, 'panels', null);
  setStatus(key, { file });
}

function load(text, file) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const root = doc.documentElement;
  if (doc.getElementsByTagName('parsererror').length || !root || root.localName !== 'svg') { fail('notSvg', file); return; }
  const items = collect(root, doc);
  if (!items.length) { fail('noShapes', file); return; }
  const frame = {};
  for (const a of ['viewBox', 'width', 'height']) { const v = root.getAttribute(a); if (v) frame[a] = v; }
  source = { id: ++sourceCount, items, frame, file, doc, root, scale: null, panelBox: null, framed: false };
  show(drawingImg, 'drawing', text);
  empty.hidden = true; previews.hidden = false; viewField.hidden = false;
  run();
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
      if (d && (stroke || fill)) items.push({ d, m: own, stroke, fill });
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
  busy = false;
  main.setAttribute('aria-busy', 'false');
  if (data.error) { fail('failed', source.file); return; }
  const { file } = source;
  if (!source.framed && data.inkBox) showWholeDrawing(data.inkBox);
  source.panelBox = data.panelBox;
  syncSheetFields();
  lastSheets = data.sheets;
  renderSummary();
  if (!data.count) {
    result = null; downloadBtn.disabled = true; show(panelsImg, 'panels', null);
    panelsImg.alt = t(k('panelsAlt'), { count: 0 });
    setStatus('none', { file });
    return;
  }
  const base = file.replace(/\.svg$/i, '') || 'drawing';
  if (data.sheets) {
    const n = data.sheets.summary.length;
    result = { svg: data.sheets.svg, file: `${base}-sheets.svg` };
    show(panelsImg, 'panels', data.sheets.preview);
    panelsImg.alt = t(k('sheetsAlt'), { count: data.count, sheets: n });
    panelsCaption.textContent = t(k('sheetsTitle'));
    panelsToggle.textContent = t(k('view.sheets'));
    const placed = data.count - data.sheets.tooLarge;
    setStatus(data.sheets.tooLarge ? (n === 1 ? 'someOneSheet' : 'someSheets') : n === 1 ? 'oneSheet' : 'sheets', { count: data.count, placed, sheets: n, file });
  } else {
    result = { svg: data.svg, file: `${base}-panels.svg` };
    show(panelsImg, 'panels', data.svg);
    panelsImg.alt = t(k('panelsAlt'), { count: data.count });
    panelsCaption.textContent = t(k('panels'));
    panelsToggle.textContent = t(k('view.panels'));
    setStatus(data.count === 1 ? 'one' : 'done', { count: data.count, file });
  }
  downloadBtn.disabled = false;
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

let lastSheets = null;
function renderSummary() {
  summary.replaceChildren();
  if (!lastSheets || settings.output !== 'sheets') return;
  const unit = t(k(`unit.${settings.unit}`));
  lastSheets.summary.forEach((s, i) => {
    const key = !s.moved ? 'sheet.kept' : s.moved === s.count ? 'sheet.packed' : 'sheet.mixed';
    summary.append(h('li', {}, t(k(key), { n: i + 1, count: s.count, moved: s.moved, w: toUnit(s.used.width), h: toUnit(s.used.height), unit })));
  });
  if (lastSheets.tooLarge) summary.append(h('li', { class: 'sp-warn' }, t(k('status.tooLarge'), { count: lastSheets.tooLarge })));
  if (!lastSheets.summary.length && !lastSheets.tooLarge) summary.append(h('li', { class: 'sp-warn' }, t(k('status.badSheet'))));
}

function run() {
  if (!source) return;
  jobId++;
  downloadBtn.disabled = true;
  main.setAttribute('aria-busy', 'true');
  setStatus(settings.output === 'sheets' ? 'laying' : 'working');
  const { width, height, margin, spacing } = settings.sheet;
  const sheet = settings.output === 'sheets' ? { width, height, margin, spacing, rotate: settings.rotate === 'yes', scale: scale() } : null;
  if (!worker || busy) startWorker();
  busy = true;
  worker.postMessage({ id: jobId, sourceId: source.id, items: source.items, frame: source.frame, gap: settings.gap, fill: settings.fill, sheet });
}

function download() {
  if (!result) return;
  const url = URL.createObjectURL(new Blob([result.svg], { type: 'image/svg+xml' }));
  const a = h('a', { href: url, download: result.file, class: 'sr-only' });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(t(k('downloaded'), { file: result.file }));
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
