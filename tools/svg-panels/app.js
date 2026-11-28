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

extendStrings(strings);

const TOOL_ID = 'svg-panels';
const name = t(`${TOOL_ID}.name`);
const { main } = initPage({ toolId: TOOL_ID, toolName: name, license: 'MIT', sourcePath: 'tools/svg-panels/' });

const GAPS = ['off', 'small', 'medium', 'large'];
const FILLS = ['varied', 'plain'];
const MAX_BYTES = 20 * 1024 * 1024;

// Saved: settings only. Drawings are never stored.
const store = openStore(TOOL_ID, { version: 1 });
const saving = await guardStore(store, name);
const saved = (saving && store.get('settings', {})) || {};
const settings = {
  gap: GAPS.includes(saved.gap) ? saved.gap : 'small',
  fill: FILLS.includes(saved.fill) ? saved.fill : 'varied',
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

const drawingImg = h('img', { class: 'sp-img', alt: t(k('drawingAlt')) });
const panelsImg = h('img', { class: 'sp-img', alt: '' });
const figure = (img, label, which) => h('figure', { class: 'sp-figure', 'data-which': which },
  h('figcaption', { class: 'sp-caption' }, label), h('div', { class: 'sp-frame' }, img));
const drawingFig = figure(drawingImg, t(k('drawing')), 'drawing');
const panelsFig = figure(panelsImg, t(k('panels')), 'panels');
const empty = h('p', { class: 'sp-empty' }, t(k('drop')));
const previews = h('div', { class: 'sp-previews', 'data-show': 'panels', hidden: true }, drawingFig, panelsFig);
const viewField = seg('view', ['drawing', 'panels'], 'panels', (v) => { previews.dataset.show = v; });
viewField.classList.add('sp-view-toggle');
viewField.hidden = true;
const view = h('section', { class: 'sp-view', 'aria-label': t(k('preview')) }, viewField, empty, previews);

main.append(
  h('h1', { class: 'tool-title' }, name),
  h('p', { class: 'sp-intro' }, t(k('intro'))),
  h('div', { class: 'sp-layout' },
    h('div', { class: 'sp-actions' }, openBtn, exampleBtn, fileInput),
    view,
    h('div', { class: 'sp-result' }, status, downloadBtn),
    gapField, fillField,
    h('p', { class: 'sp-method' }, t(k('method')))),
);

// Loading --------------------------------------------------------------

let source = null; // { items, frame, file, text }
let result = null; // { svg, file }
let jobId = 0;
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
  source = null; result = null;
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
  source = { items, frame, file };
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

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
worker.addEventListener('message', ({ data }) => {
  if (data.id !== jobId || !source) return;
  main.setAttribute('aria-busy', 'false');
  if (data.error) { fail('failed', source.file); return; }
  const { file } = source;
  if (!data.count) {
    result = null; downloadBtn.disabled = true; show(panelsImg, 'panels', null);
    panelsImg.alt = t(k('panelsAlt'), { count: 0 });
    setStatus('none', { file });
    return;
  }
  result = { svg: data.svg, file: `${file.replace(/\.svg$/i, '') || 'drawing'}-panels.svg` };
  show(panelsImg, 'panels', data.svg);
  panelsImg.alt = t(k('panelsAlt'), { count: data.count });
  downloadBtn.disabled = false;
  setStatus(data.count === 1 ? 'one' : 'done', { count: data.count, file });
});

function run() {
  if (!source) return;
  jobId++;
  downloadBtn.disabled = true;
  main.setAttribute('aria-busy', 'true');
  setStatus('working');
  worker.postMessage({ id: jobId, items: source.items, frame: source.frame, gap: settings.gap, fill: settings.fill });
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
