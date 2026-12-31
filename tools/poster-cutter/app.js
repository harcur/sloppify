// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

import { initPage, guardStore } from '../../shared/page.js';
import { extendStrings, t as translate } from '../../shared/i18n.js';
import { h } from '../../shared/dom.js';
import { toast } from '../../shared/toast.js';
import { openStore } from '../../shared/storage.js';
import { strings } from './strings.js';
import {
  PAPERS, MAX_MARGIN, MAX_OVERLAP, clamp, sheetSpec, fillScale, scaleRange, layout, sheetKey, sheetLabel,
  parseNumber, toSlider, fromSlider, snapScale, readSettings,
} from './logic.js';
import { place, draw } from './preview.js';
import { openPdf, runJob } from './source.js';

extendStrings(strings);

const TOOL_ID = 'poster-cutter';
const t = (key, vars) => translate(`${TOOL_ID}.${key}`, vars);
const name = t('name');
const { main } = initPage({ toolId: TOOL_ID, toolName: name, license: 'MIT', sourcePath: 'tools/poster-cutter/' });
const store = openStore(TOOL_ID, { version: 1 });
const canSave = await guardStore(store, name);

const usesInches = /-(US|CA|MX|PH)\b/i.test(navigator.language);
const settings = readSettings(canSave ? store.get('settings') : null, usesInches);

// State ------------------------------------------------------------------
let file = null; // { name, doc }
let page = null; // the drawn page, from source.js
let landscape = false;
let scale = 1;
let fit = { axis: 'cols', n: 2 }; // kept when the paper changes; null for a chosen size
let align = { x: 0.5, y: 0.5 };
let skipped = new Set();
let spread = 0; // 0 poster, 1 sheets; in between while animating
let viewSheets = false;
let opening = 0;
let exporting = false;

let sheet, range, lay;
function compute() {
  sheet = sheetSpec({ ...settings, landscape });
  range = scaleRange(page, sheet);
  if (fit) scale = fillScale(page, sheet, fit.axis, fit.n);
  scale = clamp(scale, range.min, range.max);
  const before = lay;
  lay = layout(page, sheet, { scale, alignX: align.x, alignY: align.y });
  if (before?.cols !== lay.cols || before?.rows !== lay.rows) skipped = new Set();
}

function update({ save = false } = {}) {
  if (!page) return;
  if (save && canSave) store.set('settings', settings);
  compute();
  syncControls();
  render();
}
const setScale = (next, nextFit = null) => { scale = next; fit = nextFit; update(); };
const setting = (key, value) => { settings[key] = value; update({ save: true }); };

const MM = { cm: 10, in: 25.4 };
const len = (mm) => (mm / MM[settings.unit]).toFixed(1);

// Building blocks ----------------------------------------------------------
let uid = 0;
const newId = () => `pc-${++uid}`;

function segmented(label, options, onpick) {
  const id = newId();
  const buttons = options.map(([value, text]) => h('button', {
    type: 'button', class: 'seg-btn', onclick: () => onpick(value),
  }, text));
  return {
    el: h('div', { class: 'pc-field' },
      h('span', { class: 'pc-label', id }, label),
      h('div', { class: `seg pc-seg pc-seg-${options.length}`, role: 'group', 'aria-labelledby': id }, buttons)),
    set: (value) => buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(options[i][0] === value))),
  };
}

function slider(label, max, key) {
  const id = newId();
  const input = h('input', { type: 'range', class: 'pc-range', id, min: 0, max, step: 1 });
  const value = h('output', { class: 'pc-value', for: id });
  input.addEventListener('input', () => setting(key, Number(input.value)));
  return {
    el: h('div', { class: 'pc-field' }, h('div', { class: 'pc-row' }, h('label', { class: 'pc-label', for: id }, label), value), input),
    sync() {
      const text = `${len(settings[key])} ${settings.unit}`;
      input.value = settings[key];
      input.setAttribute('aria-valuetext', text);
      value.textContent = text;
    },
  };
}

function stepper(axis) {
  const id = newId();
  const value = h('span', { class: 'pc-step-value' });
  const target = (d) => lay[axis] + d;
  const button = (d, text, label) => h('button', {
    type: 'button', class: 'pc-step', 'aria-label': label,
    onclick: (e) => {
      const n = target(d);
      if (e.currentTarget.getAttribute('aria-disabled') !== 'true') setScale(fillScale(page, sheet, axis, n), { axis, n });
    },
  }, text);
  const less = button(-1, '−', t(`${axis}.less`));
  const more = button(1, '+', t(`${axis}.more`));
  return {
    el: h('div', { class: 'pc-field' },
      h('span', { class: 'pc-label', id }, t(axis)),
      h('div', { class: 'pc-stepper', role: 'group', 'aria-labelledby': id }, less, value, more)),
    sync() {
      value.textContent = lay[axis];
      const off = (d) => {
        const n = target(d);
        const s = n < 1 ? 0 : fillScale(page, sheet, axis, n);
        return String(s < range.min || s > range.max * 1.000001);
      };
      // Not "disabled", which would drop keyboard focus at the limit.
      less.setAttribute('aria-disabled', off(-1));
      more.setAttribute('aria-disabled', off(1));
    },
  };
}

function numberField(label, read, write) {
  const id = newId();
  const text = h('label', { class: 'pc-label', for: id }, label());
  const input = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', class: 'pc-input', id });
  let typing = false;
  input.addEventListener('input', () => {
    const v = parseNumber(input.value);
    if (!(v > 0)) return;
    typing = true;
    write(v);
    typing = false;
  });
  input.addEventListener('change', () => { input.value = read(); });
  return {
    el: h('div', { class: 'pc-field' }, text, input),
    sync() { text.textContent = label(); if (!typing) input.value = read(); },
  };
}

function checkbox(label, key) {
  const input = h('input', { type: 'checkbox', class: 'pc-check' });
  input.addEventListener('change', () => setting(key, input.checked));
  return { el: h('label', { class: 'pc-check-row' }, input, label), sync: () => { input.checked = settings[key]; } };
}

const group = (title, ...children) => h('section', { class: 'pc-group' }, h('h2', { class: 'pc-heading' }, title), children);

// Start screen ---------------------------------------------------------------
const fileInput = h('input', { type: 'file', accept: 'application/pdf,.pdf', class: 'sr-only', tabindex: '-1', 'aria-hidden': 'true' });
fileInput.addEventListener('change', () => {
  const f = fileInput.files?.[0];
  fileInput.value = '';
  if (f) openFile(f.name, () => f.arrayBuffer());
});
const message = h('p', { class: 'pc-message', role: 'status' });
const chooseButton = h('button', { type: 'button', class: 'btn btn-primary', onclick: () => fileInput.click() }, t('choose'));
const start = h('div', { class: 'pc-start' },
  h('p', { class: 'pc-intro' }, t('intro')),
  h('div', { class: 'pc-drop' },
    h('p', { class: 'pc-drop-title' }, t('drop')),
    h('div', { class: 'pc-drop-actions' },
      chooseButton,
      h('button', {
        type: 'button', class: 'btn',
        onclick: () => openFile(t('sampleFile'), () => runJob('sample', { caption: t('sampleCaption') })),
      }, t('sample'))),
    h('p', { class: 'pc-private' }, t('private'))));

// Workspace: preview -----------------------------------------------------------
const canvas = h('canvas', { class: 'pc-canvas', 'aria-hidden': 'true' });
const sheetLayer = h('div', { class: 'pc-sheets', role: 'group', 'aria-label': t('sheets') });
const stage = h('div', { class: 'pc-stage' }, canvas, sheetLayer);
const fileName = h('span', { class: 'pc-file-name' });
const pageText = h('span', { class: 'pc-page-text' });
const pageStep = (d, text, label) => h('button', {
  type: 'button', class: 'pc-step', 'aria-label': label, onclick: () => showPage(page.number + d),
}, text);
const pageNav = h('div', { class: 'pc-pages' }, pageStep(-1, '−', t('pagePrev')), pageText, pageStep(1, '+', t('pageNext')));
const viewSwitch = segmented(t('view'), [[false, t('view.0')], [true, t('view.1')]], setView);
const summary = h('p', { class: 'pc-summary' });
const hint = h('p', { class: 'pc-hint' });
const live = h('p', { class: 'sr-only', role: 'status' });

// Workspace: controls ------------------------------------------------------------
const sizeId = newId();
const sizeInput = h('input', { type: 'range', class: 'pc-range', id: sizeId, min: 0, max: 1000, step: 1 });
// Snapping only while dragging: with the keyboard it would trap the slider.
let dragging = false;
sizeInput.addEventListener('pointerdown', () => { dragging = true; });
for (const type of ['pointerup', 'pointercancel', 'blur', 'keydown']) sizeInput.addEventListener(type, () => { dragging = false; });
sizeInput.addEventListener('input', () => {
  const wanted = fromSlider(sizeInput.value / 1000, range);
  const next = dragging ? snapScale(wanted, page, sheet, range) : { scale: wanted, fit: null };
  setScale(next.scale, next.fit);
});

const cols = stepper('cols');
const rows = stepper('rows');
const unitVar = () => ({ unit: settings.unit });
const widthField = numberField(() => t('width', unitVar()), () => len(lay.w), (v) => setScale((v * MM[settings.unit]) / page.w));
const heightField = numberField(() => t('height', unitVar()), () => len(lay.h), (v) => setScale((v * MM[settings.unit]) / page.h));
const percentField = numberField(() => t('percent'), () => String(Math.round(scale * 1000) / 10), (v) => setScale(v / 100));
const actual = h('button', { type: 'button', class: 'btn btn-link', onclick: () => setScale(1) }, t('actual'));

const paperId = newId();
const paperSelect = h('select', { class: 'pc-input', id: paperId },
  Object.keys(PAPERS).map((k) => h('option', { value: k }, t(`paper.${k}`))));
paperSelect.addEventListener('change', () => setting('paper', paperSelect.value));
const unitSwitch = segmented(t('unit'), [['cm', t('unit.cm')], ['in', t('unit.in')]], (v) => setting('unit', v));
const turnPaper = (v) => { landscape = v; fit = null; update(); };
const orientation = segmented(t('orientation'),
  [[false, t('orientation.portrait')], [true, t('orientation.landscape')]], turnPaper);
const turn = h('button', { type: 'button', class: 'btn btn-link pc-turn', onclick: () => { turnPaper(!landscape); paperSelect.focus(); } });
const margin = slider(t('margin'), MAX_MARGIN, 'margin');
const overlap = slider(t('overlap'), MAX_OVERLAP, 'overlap');

const alignSwitch = (axis) => segmented(t(`align${axis.toUpperCase()}`),
  [0, 0.5, 1].map((v) => [v, t(`align${axis.toUpperCase()}.${v}`)]), (v) => { align[axis] = v; update(); });
const alignX = alignSwitch('x');
const alignY = alignSwitch('y');
const position = group(t('position'), alignX.el, alignY.el);

const marks = checkbox(t('marks'), 'marks');
const labels = checkbox(t('labels'), 'labels');
const download = h('button', { type: 'button', class: 'btn btn-primary pc-download', onclick: exportPoster });

const workspace = h('div', { class: 'pc-work', hidden: true },
  h('div', { class: 'pc-top' },
    fileName, pageNav,
    h('button', { type: 'button', class: 'btn pc-change', onclick: () => fileInput.click() }, t('change'))),
  h('div', { class: 'pc-view' },
    stage,
    h('div', { class: 'pc-under' }, summary, viewSwitch.el),
    hint, live),
  h('div', { class: 'pc-controls' },
    group(t('size'),
      h('div', { class: 'pc-field' }, h('label', { class: 'pc-label', for: sizeId }, t('posterSize')), sizeInput),
      h('div', { class: 'pc-pair' }, cols.el, rows.el),
      h('div', { class: 'pc-trio' }, widthField.el, heightField.el, percentField.el),
      actual),
    group(t('paper'),
      h('div', { class: 'pc-pair' },
        h('div', { class: 'pc-field' }, h('label', { class: 'pc-label', for: paperId }, t('paperSize')), paperSelect),
        unitSwitch.el),
      orientation.el, turn, margin.el, overlap.el),
    position,
    group(t('extras'), marks.el, labels.el),
    h('details', { class: 'pc-help' }, h('summary', {}, t('help')),
      h('ol', {}, [1, 2, 3, 4].map((n) => h('li', {}, t(`help.${n}`))))),
    h('div', { class: 'pc-bar' }, download)));

main.append(h('h1', { class: 'tool-title' }, name), message, start, workspace, fileInput);

// Files ----------------------------------------------------------------------
async function openFile(fileLabel, getBytes) {
  const turnId = ++opening;
  message.classList.remove('pc-error');
  message.textContent = t('opening');
  let doc = null;
  try {
    doc = await openPdf(new Uint8Array(await getBytes()));
    const first = await doc.page(1);
    if (turnId !== opening) { doc.close(); return; }
    const firstFile = !file;
    file?.doc.close();
    file = { name: fileLabel, doc };
    message.textContent = '';
    start.hidden = true;
    workspace.hidden = false;
    fit = { axis: 'cols', n: 2 };
    usePage(first);
    if (firstFile) sizeInput.focus({ preventScroll: true });
  } catch (err) {
    doc?.close();
    if (turnId !== opening) return;
    // The export worker may now hold the refused file, so don't keep the old one on screen.
    file?.doc.close();
    file = page = null;
    workspace.hidden = true;
    start.hidden = false;
    message.textContent = t(`error.${['load', 'protected'].includes(err.message) ? err.message : 'failed'}`);
    message.classList.add('pc-error');
    chooseButton.focus();
  }
}

function usePage(next) {
  page = next;
  landscape = page.w > page.h;
  align = { x: 0.5, y: 0.5 };
  skipped = new Set();
  lay = null;
  update();
}

async function showPage(number) {
  if (number < 1 || number > file.doc.count) return;
  const turnId = ++opening;
  try {
    const next = await file.doc.page(number);
    if (turnId === opening) usePage(next);
  } catch {
    if (turnId === opening) toast(t('error.failed'));
  }
}

for (const type of ['dragover', 'drop']) {
  document.addEventListener(type, (e) => {
    if (![...(e.dataTransfer?.types ?? [])].includes('Files')) return;
    e.preventDefault();
    main.classList.toggle('pc-dropping', type === 'dragover');
    const f = type === 'drop' && e.dataTransfer.files[0];
    if (f) openFile(f.name, () => f.arrayBuffer());
  });
}
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) main.classList.remove('pc-dropping'); });

async function exportPoster() {
  if (exporting || !printCount()) return;
  exporting = true;
  syncDownload();
  try {
    const bytes = await runJob('export', {
      pageIndex: page.number - 1, view: page.view, transform: page.transform,
      scale, lay, skipped: [...skipped], marks: settings.marks, labels: settings.labels,
    });
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const link = h('a', { href: url, download: `${file.name.replace(/\.pdf$/i, '')}-poster.pdf` });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    toast(t('done'), 8000);
  } catch {
    toast(t('error.export'), 6000);
  }
  exporting = false;
  syncDownload();
}

// Keeping the page in step -------------------------------------------------------
const printCount = () => lay.cols * lay.rows - skipped.size;

function syncDownload() {
  if (!page) return;
  const n = printCount();
  download.textContent = exporting ? t('working') : n === 1 ? t('downloadOne') : t('download', { n });
  download.setAttribute('aria-disabled', String(exporting || n === 0));
}

let liveTimer = 0;
function syncControls() {
  const total = lay.cols * lay.rows;
  const facts = { w: len(lay.w), h: len(lay.h), unit: settings.unit, cols: lay.cols, rows: lay.rows, n: printCount() };
  const text = t(skipped.size ? 'summarySome' : 'summary', facts);
  summary.textContent = text;
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => { live.textContent = text; }, 600);

  sizeInput.value = Math.round(toSlider(scale, range) * 1000);
  sizeInput.setAttribute('aria-valuetext', text);
  for (const c of [cols, rows, widthField, heightField, percentField, margin, overlap, marks, labels]) c.sync();
  actual.hidden = Math.abs(scale - 1) < 0.0005 || range.max < 1;

  paperSelect.value = settings.paper;
  unitSwitch.set(settings.unit);
  orientation.set(landscape);
  const turned = layout(page, sheetSpec({ ...settings, landscape: !landscape }), { scale });
  const fewer = turned.cols * turned.rows;
  turn.hidden = fewer >= total;
  turn.textContent = t(fewer === 1 ? 'turnOne' : 'turn', { n: fewer, now: total });

  const roomX = lay.slackX > 1;
  const roomY = lay.slackY > 1;
  alignX.el.hidden = !roomX;
  alignY.el.hidden = !roomY;
  position.hidden = !roomX && !roomY;
  alignX.set(align.x);
  alignY.set(align.y);

  fileName.textContent = file.name;
  pageNav.hidden = file.doc.count < 2;
  pageText.textContent = t('page', { n: page.number, total: file.doc.count });
  pageNav.firstChild.setAttribute('aria-disabled', String(page.number === 1));
  pageNav.lastChild.setAttribute('aria-disabled', String(page.number === file.doc.count));
  viewSwitch.set(viewSheets);
  const canDrag = !viewSheets && (roomX || roomY);
  stage.classList.toggle('pc-movable', canDrag);
  hint.textContent = t(canDrag ? 'hintDrag' : 'hint');
  syncDownload();
}

// Preview --------------------------------------------------------------------------
let frame = 0;
function render() {
  if (!frame) frame = requestAnimationFrame(() => { frame = 0; paint(); });
}
function paint() {
  const { clientWidth: width, clientHeight: height } = stage;
  if (!page || !width) return;
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const [cw, ch] = [Math.round(width * dpr), Math.round(height * dpr)];
  if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
  const css = getComputedStyle(document.documentElement);
  const colour = (n) => css.getPropertyValue(n).trim();
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const at = draw(ctx, {
    lay, art: page, spread, width, height, skipped, marks: settings.marks, labels: settings.labels,
    colours: { bg: colour('--bg'), muted: colour('--muted'), tool: colour('--tool') },
  });
  placeSheets(at);
}

// One toggle button per sheet over the canvas. Tab reaches the group once, arrows move inside it.
let sheetGrid = '';
function placeSheets(at) {
  const shape = `${lay.cols}x${lay.rows}`;
  if (shape !== sheetGrid) {
    sheetGrid = shape;
    const buttons = [];
    for (let r = 0; r < lay.rows; r++) {
      for (let c = 0; c < lay.cols; c++) {
        const label = sheetLabel(r, c);
        buttons.push(h('button', {
          type: 'button', class: 'pc-sheet', 'aria-label': t('sheet', { label }),
          tabindex: buttons.length ? -1 : 0, 'data-row': r, 'data-col': c,
        }, h('span', { class: 'pc-sheet-tag', 'aria-hidden': 'true' }, label)));
      }
    }
    sheetLayer.replaceChildren(...buttons);
  }
  for (const b of sheetLayer.children) {
    const [r, c] = [Number(b.dataset.row), Number(b.dataset.col)];
    const box = at.hit(r, c);
    Object.assign(b.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px` });
    b.classList.toggle('pc-small', Math.min(box.w, box.h) < 40);
    b.setAttribute('aria-pressed', String(!skipped.has(sheetKey(r, c))));
  }
}

let moved = false;
sheetLayer.addEventListener('click', (e) => {
  const b = e.target.closest('.pc-sheet');
  if (!b || moved) { moved = false; return; }
  const key = sheetKey(b.dataset.row, b.dataset.col);
  if (!skipped.delete(key)) skipped.add(key);
  update();
});
sheetLayer.addEventListener('keydown', (e) => {
  const b = e.target.closest('.pc-sheet');
  const step = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[e.key];
  if (!b || !step) return;
  e.preventDefault();
  const r = clamp(Number(b.dataset.row) + step[0], 0, lay.rows - 1);
  const c = clamp(Number(b.dataset.col) + step[1], 0, lay.cols - 1);
  const next = sheetLayer.children[r * lay.cols + c];
  b.tabIndex = -1;
  next.tabIndex = 0;
  next.focus();
});

// Dragging moves the poster within the unused paper. The position buttons do the same.
sheetLayer.addEventListener('pointerdown', (e) => {
  moved = false;
  if (e.button !== 0 || viewSheets || !(lay.slackX > 1 || lay.slackY > 1)) return;
  const { k } = place(lay, 0, stage.clientWidth, stage.clientHeight);
  const from = { x: e.clientX, y: e.clientY, ax: align.x, ay: align.y };
  const settle = (v) => [0, 0.5, 1].find((s) => Math.abs(v - s) < 0.04) ?? clamp(v, 0, 1);
  const move = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    const [dx, dy] = [ev.clientX - from.x, ev.clientY - from.y];
    if (!moved && Math.hypot(dx, dy) < 5) return;
    moved = true;
    if (lay.slackX > 1) align.x = settle(from.ax + dx / (lay.slackX * k));
    if (lay.slackY > 1) align.y = settle(from.ay + dy / (lay.slackY * k));
    update();
  };
  const end = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
});

let animation = 0;
function setView(sheets) {
  viewSheets = sheets;
  syncControls();
  cancelAnimationFrame(animation);
  const from = spread;
  const to = sheets ? 1 : 0;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { spread = to; paint(); return; }
  const began = performance.now();
  const tick = (now) => {
    const p = clamp((now - began) / 320, 0, 1);
    spread = p === 1 ? to : from + (to - from) * (1 - (1 - p) ** 3);
    paint();
    if (p < 1) animation = requestAnimationFrame(tick);
  };
  animation = requestAnimationFrame(tick);
}

new ResizeObserver(render).observe(stage);
new MutationObserver(render).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', render);
