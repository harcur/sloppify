// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

import { readFileSync, writeFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { trackExternalRequests, markNoticeSeen, expectAccessible } from './helpers.js';

let external;
test.beforeEach(async ({ page, baseURL }) => {
  external = trackExternalRequests(page, baseURL);
  await markNoticeSeen(page);
});
test.afterEach(() => { expect(external, 'requests outside the site').toEqual([]); });

const canvas = (page) => page.getByRole('application', { name: '3D view of the lamp' });
const status = (page) => page.getByRole('status').filter({ hasText: /pieces|No pieces/ });

// data-ready changes with every result.
async function ready(page, previous) {
  await expect(canvas(page)).toHaveAttribute('data-ready', previous === undefined ? /\d+/ : new RegExp(`^(?!${previous}$)\\d+$`), { timeout: 20000 });
  return canvas(page).getAttribute('data-ready');
}
// Phones keep the settings in the options sheet, behind tabs; wider screens
// open them in a floating box from the top bar.
async function openPanel(page, name = 'Draw') {
  const more = page.getByRole('button', { name: 'Options' });
  if (await more.isVisible()) {
    const sheet = page.getByRole('dialog', { name: 'Options' });
    if (!(await sheet.isVisible())) await more.click();
    await page.getByRole('tab', { name }).click();
    return;
  }
  const btn = page.getByRole('button', { name, exact: true });
  // (A stage's button moves to that stage first; again, it opens its panel.)
  if (await btn.getAttribute('aria-expanded') !== 'true') await btn.click();
  if (await btn.getAttribute('aria-expanded') !== 'true') await btn.click();
  await expect(page.getByRole('region', { name, exact: true })).toBeVisible();
}
const openOptions = (page) => openPanel(page, 'Draw');
// Moves to a stage (its button in the top bar, or on a phone the row of stages).
async function toStage(page, name) {
  const sheet = page.getByRole('dialog', { name: 'Options' });
  if (await sheet.isVisible()) { await page.keyboard.press('Escape'); await expect(sheet).toBeHidden(); }
  await page.locator(`button[data-stage="${name.toLowerCase()}"]:visible`).first().click();
  await expect(canvas(page)).toHaveAttribute('data-stage', name.toLowerCase());
}
async function closeSheet(page) {
  const sheet = page.getByRole('dialog', { name: 'Options' });
  if (await sheet.isVisible()) { await page.keyboard.press('Escape'); await expect(sheet).toBeHidden(); }
}
// The tabs' sections fold; some start folded.
// (Export's are in three parts, with a switch: 'jig' is the Holder part.)
const PART = { glass: 'Glass', render: 'Glass', cover: 'Pattern', outlines: 'Pattern', sheet: 'Pattern', jig: 'Holder', jigmore: 'Holder', cut: 'Holder' };
async function openPart(page, name) {
  const radio = page.getByRole('group', { name: 'What to export' }).getByRole('radio', { name });
  if (!(await radio.isChecked())) await page.getByRole('group', { name: 'What to export' }).getByText(name, { exact: true }).click();
  await expect(radio).toBeChecked();
}
async function openSection(page, id) {
  if (PART[id]) await openPart(page, PART[id]);
  if (id === 'jig') return;
  const sec = page.locator(`details[data-section="${id}"]`);
  if (!(await sec.evaluate((el) => el.open))) await sec.locator(':scope > summary').click();
  await expect(sec).toHaveAttribute('open', '');
}
// Opens the tool and fills the whole (blank) lamp with rows of pieces, in the
// Panels stage with Select, for the tests that work on finished pieces.
async function openFilled(page) {
  await page.goto('./tools/lamp-panels/');
  const r = await ready(page);
  await openPanel(page, 'Panels');
  await page.getByRole('button', { name: 'Fill all the gaps' }).click();
  await ready(page, r);
  await closeSheet(page);
}
// Clears the lamp and fills it again with pieces of another size.
async function refill(page, size, r) {
  await openPanel(page, 'Draw');
  await page.getByRole('button', { name: 'Clear all lines' }).click();
  r = await ready(page, r);
  await openPanel(page, 'Panels');
  const field = page.getByRole('spinbutton', { name: 'Piece size (mm)' });
  await field.fill(String(size));
  await field.press('Tab');
  await page.getByRole('button', { name: 'Fill all the gaps' }).click();
  return ready(page, r);
}
// A point on the lamp, as fractions across and down a box round it: the
// lamp is sized by the view's height, and on wide screens the view is
// wider than the lamp.
// The canvas's box, plus `mid`: where the lamp's middle is across it. On
// desktop the lamp centres between the floating boxes, like the app does.
async function lampBox(page) {
  const box = await canvas(page).boundingBox();
  const [l, r] = await page.evaluate(() => {
    const c = document.querySelector('canvas.lp-canvas').getBoundingClientRect();
    const at = (s) => { const el = document.querySelector(s); return el && !el.hidden && el.isConnected ? el.getBoundingClientRect() : null; };
    const t = at('.lp-float-tool'), b = at('.lp-float-panel');
    return [t ? t.right - c.left : 0, b ? c.right - b.left : 0];
  });
  return { ...box, mid: l + r < box.width * 0.6 ? (box.width + l - r) / 2 : box.width / 2 };
}

function onLamp(box, fx, fy) {
  const s = Math.min(box.width, box.height * 1.6);
  return { x: box.mid + (fx - 0.5) * s, y: box.height * fy };
}
const pieces = async (page) => Number((await status(page).textContent()).match(/^(\d+) pieces/)[1]);

test('opens on a bare dome to sculpt; filling the gaps is up to you', async ({ page }) => {
  await page.goto('./tools/lamp-panels/');
  const r = await ready(page);
  await expect(canvas(page)).toHaveAttribute('data-stage', 'sculpt');
  await expect(status(page)).toHaveText('No pieces yet');
  await openPanel(page, 'Panels');
  await expect(page.getByText('Nothing is drawn yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Fill all the gaps' }).click();
  await ready(page, r);
  await expect(page.getByRole('button', { name: 'Fill all the gaps' })).toBeHidden();
  await expect(status(page)).toHaveText(/^\d+ pieces, \d+ different shapes, \d+ to check$/);
  expect(await pieces(page)).toBeGreaterThan(20);
});

test('keyboard: Enter stamps at the centre mark, Ctrl+Z undoes it', async ({ page }) => {
  await openFilled(page);
  const first = await ready(page);
  const before = await status(page).textContent();
  await canvas(page).focus();
  await page.keyboard.press('s');
  await page.keyboard.press('Enter');
  const second = await ready(page, first);
  await expect(status(page)).not.toHaveText(before);
  await page.keyboard.press('Control+z');
  await ready(page, second);
  await expect(status(page)).toHaveText(before);
  await expect(page.getByRole('button', { name: 'Redo' })).toBeEnabled();
});

test('clicking the lamp stamps a piece', async ({ page }) => {
  await openFilled(page);
  const first = await ready(page);
  const before = await status(page).textContent();
  await page.keyboard.press('s');
  const box = await lampBox(page);
  await canvas(page).click({ position: { x: box.mid, y: box.height / 2 } });
  await ready(page, first);
  await expect(status(page)).not.toHaveText(before);
});

test('the design is kept across reloads', async ({ page }) => {
  await openFilled(page);
  const first = await ready(page);
  await canvas(page).focus();
  await page.keyboard.press('s');
  await page.keyboard.press('Enter');
  await ready(page, first);
  const after = await status(page).textContent();
  await page.reload();
  await ready(page);
  await expect(status(page)).toHaveText(after);
});

test('changing the shape recomputes the panels', async ({ page }) => {
  await openFilled(page);
  const first = await ready(page);
  await openPanel(page, 'Sculpt');
  await expect(page.getByRole('button', { name: 'Drum' })).toBeVisible();
  await page.getByRole('button', { name: 'Drum' }).click();
  await ready(page, first);
  await expect(page.getByRole('group', { name: 'Profile, top opening to bottom rim' })).toBeVisible();
});

test('the pattern tab shows the cutting pattern and downloads it', async ({ page }) => {
  await openFilled(page);
  await ready(page);
  await openPanel(page, 'Export');
  const sheet = page.getByRole('img', { name: 'Cutting pattern' });
  await expect(sheet).toBeVisible();
  expect(await sheet.locator('polygon').count()).toBeGreaterThan(2);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download pattern (SVG)' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('lamp-pattern.svg');
  const path = await download.path();
  const svg = await (await import('node:fs/promises')).readFile(path, 'utf8');
  expect(svg).toMatch(/^<svg[^>]*width="[\d.]+mm"/);
});

test('tabs work with the arrow keys', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phones only: wider screens open each from the top bar');
  await openFilled(page);
  await openOptions(page);
  await page.getByRole('tab', { name: 'Sculpt' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Draw' })).toBeFocused();
  await expect(page.getByRole('tab', { name: 'Draw' })).toHaveAttribute('aria-selected', 'true');
});

test('the glass thickness view can be switched off and is remembered', async ({ page }) => {
  await openFilled(page);
  await ready(page);
  await openPanel(page, 'Panels');
  await openSection(page, 'show');
  const box = page.getByRole('checkbox', { name: 'Show the glass thickness and the gaps' });
  await expect(box).toBeChecked();
  await box.uncheck();
  await page.reload();
  await ready(page);
  await openPanel(page, 'Panels');
  // (The section stays open, as it was left.)
  await expect(page.getByRole('checkbox', { name: 'Show the glass thickness and the gaps' })).not.toBeChecked();
});

test('keyboard shortcuts pick tools and list themselves', async ({ page }) => {
  await openFilled(page);
  await ready(page);
  await canvas(page).focus();
  await page.keyboard.press('v');
  await expect(page.getByRole('button', { name: 'Select and move (V)' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('d');
  await expect(page.getByRole('button', { name: 'Pen (D)' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('?');
  const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(dialog).toBeVisible();
  await expectAccessible(page, 'lamp panels, shortcuts');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('a piece can be selected and nudged from the keyboard, and Panels deletes nothing', async ({ page }) => {
  await openFilled(page);
  let id = await ready(page);
  const before = await status(page).textContent();
  await canvas(page).focus();
  await page.keyboard.press('v');
  await page.keyboard.press('Enter');
  const bar = page.getByRole('toolbar', { name: 'Selection' });
  await expect(bar).toBeVisible();
  await expect(bar).toContainText(/^(Piece|Node|Line)/);
  await page.keyboard.press('PageUp');
  id = await ready(page, id);
  await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled();
  await page.keyboard.press('ArrowRight');
  id = await ready(page, id);
  await expect(bar).toBeVisible();
  // Only small adjustments here: the drawing is changed in Draw.
  await page.keyboard.press('Delete');
  await expect(bar).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(bar).toBeHidden();
  await page.keyboard.press('v');
  expect(await page.evaluate(() => document.querySelector('.lp-ctx').hidden)).toBe(true);
});

// The whole point of lead lines: dragging moves things, it never adds,
// removes or breaks pieces.
test('dragging moves the lines but keeps every piece', async ({ page }) => {
  await openFilled(page);
  let id = await ready(page);
  const n = await pieces(page);
  // In Panels, where moves keep pieces fit to cut (Draw lets lines go anywhere).
  await canvas(page).focus();
  await page.keyboard.press('v');
  const box = await lampBox(page);
  const cx = box.x + box.mid, cy = box.y + box.height * 0.55;
  for (const [dx, dy] of [[60, 10], [-80, 40], [10, -90]]) {
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    for (let k = 1; k <= 8; k++) await page.mouse.move(cx + (dx * k) / 8, cy + (dy * k) / 8);
    await page.mouse.up();
    id = await ready(page, id);
    await expect(status(page)).toHaveText(new RegExp(`^${n} pieces, `));
  }
  await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled();
  // Stretched pieces may come out not quite flat, but never with
  // inside corners too tight to cut.
  await openPanel(page, 'Panels');
  await expect(page.locator('[data-section="check"] .lp-checks')).not.toContainText(/sharp|too tight/);
});

test('sculpting pushes the shape out, and undo takes it back', async ({ page }) => {
  await openFilled(page);
  let id = await ready(page);
  await canvas(page).focus();
  await page.keyboard.press('b');
  await expect(page.getByRole('button', { name: 'Sculpt the shape (B)' })).toHaveAttribute('aria-pressed', 'true');
  const box = await lampBox(page);
  const cx = box.x + box.mid, cy = box.y + box.height / 2;
  await page.mouse.move(box.x + 2, box.y + 2);
  await page.waitForTimeout(100);
  const before = await canvas(page).screenshot();
  await page.mouse.move(cx - 30, cy);
  await page.mouse.down();
  for (let k = 1; k <= 10; k++) await page.mouse.move(cx - 30 + k * 6, cy);
  await page.mouse.up();
  id = await ready(page, id);
  await page.mouse.move(box.x + 2, box.y + 2);
  await page.waitForTimeout(100);
  expect((await canvas(page).screenshot()).equals(before), 'the lamp looks different').toBe(false);
  await page.keyboard.press('x');
  await expect(page.getByRole('status').first()).toHaveText('Lower');
  await page.keyboard.press('Control+z');
  await ready(page, id);
});

test('on a phone, holding a tool opens its settings in a popup', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phones only: wider screens show the settings beside the lamp');
  await openFilled(page);
  await ready(page);
  await toStage(page, 'Sculpt');
  const sculpt = page.getByRole('button', { name: 'Sculpt the shape (B)' });
  const box = await sculpt.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(600);
  await page.mouse.up();
  const pop = page.getByRole('dialog', { name: 'Sculpt the shape (B)' });
  await expect(pop).toBeVisible();
  await expect(sculpt).toHaveAttribute('aria-pressed', 'true');
  await expectAccessible(page, 'lamp panels, tool popup');
  await pop.getByText('Lower', { exact: true }).click();
  await pop.getByLabel('Brush size (mm)').fill('120');
  await expect(pop.locator('output').first()).toHaveText('120');
  await page.keyboard.press('Escape');
  await expect(pop).toBeHidden();
  // Tapping the tool in use opens it again, with the choices kept.
  await sculpt.click();
  await expect(pop).toBeVisible();
  await expect(pop.getByRole('radio', { name: 'Lower' })).toBeChecked();
  await canvas(page).click({ position: { x: 20, y: 20 } });
  await expect(pop).toBeHidden();
});

test('a piece can be filled with a number of smaller pieces', async ({ page }) => {
  await openFilled(page);
  const first = await ready(page);
  const n = await pieces(page);
  await page.keyboard.press('f');
  await expect(page.getByRole('button', { name: 'Fill a gap or split a piece (F)' })).toHaveAttribute('aria-pressed', 'true');
  // 6 by default; [ three times makes it 3.
  await page.keyboard.press('[');
  await page.keyboard.press('[');
  await page.keyboard.press('[');
  await expect(page.getByRole('status').first()).toHaveText('Subdivide into 3 pieces');
  const box = await lampBox(page);
  await canvas(page).click({ position: { x: box.mid, y: box.height * 0.55 } });
  await ready(page, first);
  // Each copy (6, or 12 with mirror images) becomes 3: 2 more each.
  expect([12, 24]).toContain(await pieces(page) - n);
});

test('big pieces that can\'t be flat split until they are', async ({ page }) => {
  await openFilled(page);
  let r = await ready(page);
  r = await refill(page, 200, r);
  // A tight limit, so there's something to find.
  await openSection(page, 'flat');
  const limit = page.getByRole('spinbutton', { name: 'Flat within (mm)' });
  await limit.fill('0.2');
  await limit.press('Tab');
  await expect(status(page)).not.toHaveText(/ 0 to check/);
  const check = async () => Number((await status(page).textContent()).match(/(\d+) to check/)[1]);
  const before = await check();
  expect(before).toBeGreaterThan(0);
  r = await canvas(page).getAttribute('data-ready');
  await page.getByRole('button', { name: 'Split pieces until flat' }).click();
  await ready(page, r);
  expect(await check()).toBeLessThan(before);
});

test('an area can be opened, with no glass, and closed again', async ({ page }) => {
  await openFilled(page);
  let id = await ready(page);
  const n = await pieces(page);
  await page.keyboard.press('h');
  await expect(canvas(page)).toHaveAttribute('data-stage', 'draw');
  await expect(page.getByRole('button', { name: 'Opening: leave an area without glass (H)' })).toHaveAttribute('aria-pressed', 'true');
  const box = await lampBox(page), at = { x: box.mid, y: box.height * 0.55 };
  await canvas(page).click({ position: at });
  id = await ready(page, id);
  expect(await pieces(page)).toBeLessThan(n);
  await canvas(page).click({ position: at });
  await ready(page, id);
  expect(await pieces(page)).toBe(n);
});

test('stamping a hole leaves no glass there', async ({ page }) => {
  await openFilled(page);
  const id = await ready(page);
  await page.keyboard.press('s');
  await page.keyboard.press('h');
  await expect(page.getByRole('status').first()).toContainText('cuts holes');
  const box = await lampBox(page), at = { x: box.mid, y: box.height * 0.55 };
  await canvas(page).click({ position: at });
  await ready(page, id);
  // (The view is a little taller there on a phone.)
  await toStage(page, 'Panels');
  const now = await lampBox(page);
  await canvas(page).click({ position: { x: now.mid, y: now.height * 0.55 } });
  await expect(page.locator('.lp-ctx-info')).toHaveText(/^Opening/);
});

test('Panels: a piece says how it fits and offers nothing to do; seams are marked and listed', async ({ page }) => {
  await openFilled(page);
  await refill(page, 150, await ready(page));
  const seam = page.locator('[data-section="fit"] .lp-checks button').first();
  await expect(seam).toHaveText(/^\w+ and \w+: [\d.]+ mm gap inside, [\d.]+ mm step$/);
  const text = await seam.textContent();
  await expectAccessible(page, 'lamp panels, how the pieces fit');
  await seam.click();
  await closeSheet(page);
  await expect(page.locator('.lp-ctx-info')).toHaveText(text);
  await page.keyboard.press('Escape');
  const box = await lampBox(page);
  // (Wherever the middle of a piece is: a node or line gives other words.)
  await expect(async () => {
    for (const y of [0.5, 0.56, 0.62, 0.68]) {
      await canvas(page).click({ position: { x: box.mid + 14, y: box.height * y } });
      if (/off flat/.test(await page.locator('.lp-ctx-info').textContent())) return;
    }
    throw new Error('no piece selected');
  }).toPass();
  const bar = page.getByRole('toolbar', { name: 'Selection' });
  await expect(bar.getByRole('button')).toHaveCount(1);
  await expect(bar.getByRole('button', { name: /^Done/ })).toBeVisible();
  // The drawing tools are in Draw.
  await expect(page.getByRole('button', { name: 'Stamp (S)' })).toBeHidden();
  await toStage(page, 'Draw');
  await expect(page.getByRole('button', { name: 'Stamp (S)' })).toBeVisible();
});

test('several things can be selected and deleted together', async ({ page, isMobile }) => {
  await openFilled(page);
  const id = await ready(page);
  const n = await pieces(page);
  await toStage(page, 'Draw');
  await page.keyboard.press('v');
  // Two nodes that show.
  const at = await lampBox(page);
  const spots = [];
  for (let y = 0.45; y < 0.8 && spots.length < 2; y += 0.02) {
    await page.keyboard.press('Escape');
    await canvas(page).click({ position: { x: at.mid, y: at.height * y } });
    const info = page.locator('.lp-ctx-info');
    if (await page.locator('.lp-ctx').isVisible() && /^(Node|Line|Curve)/.test(await info.textContent()) && (!spots.length || y - spots[0] > 0.08)) spots.push(y);
  }
  expect(spots.length).toBe(2);
  await page.keyboard.press('Escape');
  await canvas(page).click({ position: { x: at.mid, y: at.height * spots[0] } });
  if (isMobile) {
    const more = page.getByRole('button', { name: /Add to the selection/ });
    await more.click();
    await expect(more).toHaveAttribute('aria-pressed', 'true');
    await canvas(page).click({ position: { x: at.mid, y: at.height * spots[1] } });
  } else await canvas(page).click({ position: { x: at.mid, y: at.height * spots[1] }, modifiers: ['ControlOrMeta'] });
  await expect(page.locator('.lp-ctx-info')).toHaveText('2 selected');
  await expectAccessible(page, 'lamp panels, several selected');
  await page.getByRole('button', { name: /^Delete/ }).click();
  await expect(page.locator('.lp-ctx')).toBeHidden();
  await ready(page, id);
  expect(await pieces(page)).toBeLessThan(n);
});

test('an outline can be drawn point by point', async ({ page }) => {
  await openFilled(page);
  const first = await ready(page);
  const before = await status(page).textContent();
  await canvas(page).focus();
  await page.keyboard.press('d');
  const box = await lampBox(page);
  const cx = box.mid, cy = box.height / 2, r = Math.min(box.width, box.height) * 0.1;
  for (const [x, y] of [[-r, -r], [r, -r], [r, r], [-r, r], [-r, -r]]) await canvas(page).click({ position: { x: cx + x, y: cy + y } });
  await ready(page, first);
  await expect(status(page)).not.toHaveText(before);
});

test('the pen: a click puts a corner, a drag a smooth node, the first node closes', async ({ page }) => {
  await openFilled(page);
  const first = await ready(page);
  await canvas(page).focus();
  await page.keyboard.press('d');
  const box = await lampBox(page);
  const cx = box.x + box.mid, cy = box.y + box.height * 0.55, r = Math.min(box.width, box.height) * 0.12;
  const bar = page.getByRole('toolbar', { name: 'Line being drawn' });
  await expect(bar).toBeHidden();
  await page.mouse.click(cx - r, cy - r * 0.6);
  await expect(bar).toBeVisible();
  // A drag puts a node and pulls out its handles; the view doesn't turn.
  await page.mouse.move(cx + r, cy - r * 0.6);
  await page.mouse.down();
  for (let k = 1; k <= 6; k++) await page.mouse.move(cx + r + k * 4, cy - r * 0.6 + k * 5);
  await page.mouse.up();
  await expect(page.getByRole('status').first()).toHaveText(/Smooth node/);
  await page.mouse.click(cx, cy + r);
  await expect(page.getByRole('status').first()).toHaveText('3 points');
  // Backspace takes a node back; put it again, then close on the first.
  await page.keyboard.press('Backspace');
  await expect(page.getByRole('status').first()).toHaveText('2 points');
  await page.mouse.click(cx, cy + r);
  await page.mouse.click(cx - r, cy - r * 0.6);
  await ready(page, first);
  await expect(bar).toBeHidden();
  await expect(page.getByRole('button', { name: /^Undo/ }).first()).toBeEnabled();
});

test('the magnet turns on and off with Q, and the setting follows', async ({ page, isMobile }) => {
  await openFilled(page);
  await ready(page);
  await canvas(page).focus();
  await page.keyboard.press('d');
  await page.keyboard.press('q');
  await expect(page.getByRole('status').first()).toHaveText(/^Magnet off/);
  if (!isMobile) await expect(page.getByRole('region', { name: 'Tool settings' }).getByRole('checkbox', { name: 'Magnet (Q)' })).not.toBeChecked();
  await page.keyboard.press('q');
  await expect(page.getByRole('status').first()).toHaveText('Magnet on');
  if (!isMobile) await expect(page.getByRole('region', { name: 'Tool settings' }).getByRole('checkbox', { name: 'Magnet (Q)' })).toBeChecked();
});

test('the pen snaps to a symmetry axis, top and bottom, which divides the lamp in 8', async ({ page }) => {
  await page.goto('./tools/lamp-panels/');
  await ready(page);
  await openPanel(page, 'Draw');
  const n = page.getByLabel('Repeat around');
  await n.fill('8');
  await n.press('Tab');
  await closeSheet(page);
  await canvas(page).focus();
  await page.keyboard.press('d');
  const box = await lampBox(page), x = box.x + box.mid, middle = box.y + box.height / 2;
  // What the magnet catches at a point, and the first place it does.
  const caught = async (px, py) => { await page.mouse.move(px, py); return canvas(page).evaluate((c) => c.dataset.snap || ''); };
  const find = async (want, from, dx, dy, steps) => {
    for (let k = 0; k < steps; k++) {
      const q = [from[0] + dx * k, from[1] + dy * k];
      if (want.test(await caught(...q))) return q;
    }
    throw new Error(`nothing like ${want}`);
  };
  // The rims under the middle, then along them to the first axis on the left.
  const rim = await find(/^(line|axisBottom)$/, [x, box.y + box.height - 12], 0, -5, 90);
  const mouth = await find(/^(line|node|axisTop)$/, [x, middle], 0, -4, 90);
  const bottom = await find(/^axisBottom$/, rim, -5, 0, 40), top = await find(/^axisTop$/, [mouth[0] - 8, mouth[1]], -2, 0, 40);
  await page.mouse.click(...top);
  await page.mouse.click(...bottom);
  await page.keyboard.press('Enter');
  await expect(status(page)).toHaveText(/^8 pieces, 1 different/);
});

test('each thing the magnet snaps to has its own switch, and they are kept', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the tool panel is for wide screens; phones use the popup');
  await page.goto('./tools/lamp-panels/');
  await ready(page);
  await toStage(page, 'Draw');
  await canvas(page).focus();
  await page.keyboard.press('d');
  const tools = page.getByRole('region', { name: 'Tool settings' });
  const axes = tools.getByRole('checkbox', { name: 'Symmetry axes' }), button = page.getByRole('button', { name: /^Magnet/ });
  await axes.uncheck();
  await page.reload();
  await ready(page);
  await expect(axes).not.toBeChecked();
  await expect(tools.getByRole('checkbox', { name: 'Nodes' })).toBeChecked();
  await expectAccessible(page, 'lamp panels, magnet');
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await expect(axes).toBeHidden();
});

test('a curved line is one line: selected whole, bent, and straightened', async ({ page }) => {
  await openFilled(page);
  const first = await ready(page);
  await toStage(page, 'Draw');
  await canvas(page).focus();
  await page.keyboard.press('v');
  await page.keyboard.press('Enter');
  const info = page.locator('.lp-ctx-info');
  // Step from what's at the centre to a line: Tab through until one shows.
  await expect(info).toHaveText(/^(Line|Node|Piece)/);
  if (!/^Line/.test(await info.textContent())) test.skip(true, 'no line at the centre mark');
  await page.keyboard.press('u');
  let id = await ready(page, first);
  await expect(info).toHaveText(/^Curve/);
  await page.keyboard.press('Shift+L');
  await ready(page, id);
  await page.keyboard.press('Enter');
  await expect(info).toHaveText(/^Line/);
});

test('a click just off the lamp lands on its rim; far off, nothing', async ({ page }) => {
  await openFilled(page);
  await ready(page);
  await canvas(page).focus();
  await page.keyboard.press('d');
  const box = await lampBox(page);
  // The lamp's lowest point in the middle column, from what's on screen (the
  // shape and its lines are on one canvas, the marks on another).
  const shot = (await canvas(page).screenshot()).toString('base64');
  const bottom = await page.evaluate(async ({ shot, mid, h }) => {
    const bytes = Uint8Array.from(atob(shot), (c) => c.charCodeAt(0));
    const img = await createImageBitmap(new Blob([bytes], { type: 'image/png' })), k = img.height / h;
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const col = ctx.getImageData(Math.round(mid * k), 0, 1, c.height).data;
    // (From a little above the bottom, clear of the focus outline.)
    const end = c.height - Math.round(12 * k), at = (y) => [0, 1, 2].map((d) => col[y * 4 + d]), bg = at(end);
    let y = end;
    while (y > 0 && at(y).reduce((a, v, d) => a + Math.abs(v - bg[d]), 0) <= 30) y--;
    return y / k;
  }, { shot, mid: box.mid, h: box.height });
  expect(bottom).toBeGreaterThan(box.height * 0.5);
  const live = page.getByRole('status').first();
  await page.mouse.click(box.x + box.mid, box.y + bottom + 12);
  await expect(live).toHaveText('1 points');
  if (box.height - bottom > 110) {
    await page.mouse.click(box.x + box.mid, box.y + box.height - 4);
    await expect(live).toHaveText('1 points');
  }
});

test('a box selects nodes; they merge into one, and deleted nodes keep the pieces', async ({ page, isMobile }) => {
  test.skip(isMobile, 'a box needs a mouse; touch turns the view');
  await openFilled(page);
  let ready0 = await ready(page);
  const before = await pieces(page);
  await toStage(page, 'Draw');
  await page.keyboard.press('v');
  const box = await lampBox(page);
  const band = async (x0, y0, x1, y1, modifiers = []) => {
    for (const m of modifiers) await page.keyboard.down(m);
    const a = onLamp(box, x0, y0), b = onLamp(box, x1, y1);
    await page.mouse.move(box.x + a.x, box.y + a.y);
    await page.mouse.down();
    await page.mouse.move(box.x + b.x, box.y + b.y, { steps: 8 });
    await page.mouse.up();
    for (const m of modifiers) await page.keyboard.up(m);
  };
  // From below the lamp up over the bottom rim and a row of nodes.
  await band(0.47, 0.98, 0.56, 0.74);
  const info = page.locator('.lp-ctx-info');
  await expect(info).toHaveText(/^\d+ selected$/);
  const n = Number((await info.textContent()).match(/\d+/)[0]);
  expect(n).toBeGreaterThan(1);
  // Shift adds another box to it.
  await band(0.38, 0.98, 0.45, 0.74, ['Shift']);
  await expect(info).not.toHaveText(`${n} selected`);
  await page.keyboard.press('Escape');
  await band(0.47, 0.98, 0.56, 0.74);
  await page.keyboard.press('j');
  ready0 = await ready(page, ready0);
  const merged = await pieces(page);
  expect(merged).toBeLessThan(before);
  // Nodes deleted: each joins a neighbour, the pieces round them stay.
  await page.keyboard.press('Escape');
  await expect(page.locator('.lp-ctx')).toBeHidden();
  await band(0.33, 0.98, 0.46, 0.72);
  await expect(page.locator('.lp-ctx')).toBeVisible();
  await page.keyboard.press('Delete');
  await ready(page, ready0);
  expect(await pieces(page)).toBeGreaterThan(merged / 2);
});

test('the eraser takes nodes, or whole lines, and undo brings them back', async ({ page, isMobile }) => {
  test.skip(isMobile, 'a brush drag needs a mouse; touch turns the view');
  await openFilled(page);
  const ready0 = await ready(page);
  const before = await pieces(page);
  // The design is saved shortly after each change.
  const savedNodes = (p) => p.evaluate(() => {
    const raw = localStorage.getItem('sloppify:lamp-panels:design');
    const find = (v) => (v && typeof v === 'object' ? (Array.isArray(v.nodes) ? v.nodes.length : Object.values(v).map(find).find((x) => x != null)) : null);
    return raw ? find(JSON.parse(raw)) : null;
  });
  // (More than the blank lamp's 48, which was saved first.)
  await expect.poll(() => savedNodes(page)).toBeGreaterThan(48);
  const nodes = await savedNodes(page);
  await page.keyboard.press('e');
  await page.getByRole('region', { name: 'Tool settings' }).getByRole('radio', { name: 'Nodes' }).check({ force: true });
  for (let i = 0; i < 6; i++) await page.keyboard.press(']');
  const box = await lampBox(page);
  const a = onLamp(box, 0.5, 0.35), b = onLamp(box, 0.5, 0.75);
  await page.mouse.move(box.x + a.x, box.y + a.y);
  await page.mouse.down();
  await page.mouse.move(box.x + b.x, box.y + b.y, { steps: 12 });
  await page.mouse.up();
  const ready1 = await ready(page, ready0);
  // Nodes go; the pieces round them stay.
  expect(await pieces(page)).toBe(before);
  await expect.poll(() => savedNodes(page)).toBeLessThan(nodes);
  await page.keyboard.press('Control+z');
  await ready(page, ready1);
  await expect.poll(() => savedNodes(page)).toBe(nodes);
  // Set to lines (as it is at first), the pieces either side join, or open.
  await page.getByRole('region', { name: 'Tool settings' }).getByText('Lines', { exact: true }).click();
  await page.mouse.move(box.x + a.x, box.y + a.y);
  await page.mouse.down();
  await page.mouse.move(box.x + b.x, box.y + b.y, { steps: 12 });
  await page.mouse.up();
  await expect(page.getByRole('status').first()).toHaveText(/lines erased|pieces/);
  await expect.poll(() => pieces(page)).toBeLessThan(before);
});

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path fill="none" stroke="#000" d="M20 90V10H75M20 48H60"/><circle cx="80" cy="75" r="12"/></svg>';
const svgFile = (text, name = 'f.svg') => ({ name, mimeType: 'image/svg+xml', buffer: Buffer.from(text) });

test('an SVG goes on where it is put, one or mirrored; gaps stay open until filled', async ({ page, isMobile }) => {
  await page.goto('./tools/lamp-panels/');
  let r = await ready(page);
  const file = page.locator('.lp-svg-file'), live = page.getByRole('status').first();
  await file.setInputFiles(svgFile('<svg xmlns="http://www.w3.org/2000/svg"><text>hi</text></svg>'));
  await expect(live).toContainText('No lines found in f.svg');
  await file.setInputFiles(svgFile(SVG));
  await expect(canvas(page)).toHaveAttribute('data-stage', 'draw');
  const bar = page.getByRole('toolbar', { name: 'Drawing being placed' });
  await expect(bar).toBeVisible();
  await expectAccessible(page, 'lamp panels, placing a drawing');
  // Dragged, sized, turned and flipped; Escape leaves nothing behind.
  const box = await lampBox(page), cx = box.x + box.mid, cy = box.y + box.height * 0.5;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 25, cy + 10, { steps: 4 });
  await page.mouse.up();
  await canvas(page).focus();
  for (const k of ['[', 'r', 'x', 'ArrowUp']) await page.keyboard.press(k);
  await page.keyboard.press('Escape');
  await expect(bar).toBeHidden();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled();
  // The tool brings it back; placed, its circle is a piece and the rest lines.
  await page.keyboard.press('i');
  await expect(bar).toBeVisible();
  await bar.getByRole('button', { name: /^Place/ }).click();
  r = await ready(page, r);
  expect(await pieces(page)).toBe(1);
  await expect(bar).toBeHidden();
  await page.keyboard.press('Control+z');
  r = await ready(page, r);
  await expect(status(page)).toHaveText('No pieces yet');
  if (!isMobile) {
    await page.keyboard.press('i');
    await page.getByRole('region', { name: 'Tool settings' }).getByText('Mirrored', { exact: true }).click();
    await canvas(page).focus();
    for (let i = 0; i < 20; i++) await page.keyboard.press('[');
    await page.keyboard.press('Enter');
    r = await ready(page, r);
    expect(await pieces(page)).toBe(2);
  }
  if (isMobile) { await page.keyboard.press('i'); await page.keyboard.press('Enter'); r = await ready(page, r); }
  await openPanel(page, 'Panels');
  await expect(page.getByText('stay open with no glass')).toBeVisible();
  await page.getByRole('button', { name: 'Fill all the gaps' }).click();
  await ready(page, r);
  expect(await pieces(page)).toBeGreaterThan(20);
});

test('drawing: a line anywhere, off the rims; it bends, gets nodes, and is erased', async ({ page, isMobile }) => {
  test.skip(isMobile, 'mouse drags and double-clicks');
  await page.goto('./tools/lamp-panels/');
  let r = await ready(page);
  await canvas(page).focus();
  await page.keyboard.press('d');
  const box = await lampBox(page), x = box.x + box.mid, y = box.y + box.height * 0.55, w = box.height * 0.1;
  const saved = () => page.evaluate(() => {
    const find = (v) => (v && typeof v === 'object' ? (Array.isArray(v.edges) ? v.edges.length : Object.values(v).map(find).find((q) => q != null)) : null);
    return find(JSON.parse(localStorage.getItem('sloppify:lamp-panels:design')));
  });
  // Six copies and their mirror images, off the mirror line in the middle.
  await page.mouse.click(x + w * 0.4, y);
  await page.mouse.click(x + w * 1.2, y + w * 0.3);
  await page.keyboard.press('Enter');
  r = await ready(page, r);
  await expect(status(page)).toHaveText('No pieces yet');
  await expect.poll(saved).toBe(48 + 12);
  await page.keyboard.press('v');
  const mx = x + w * 0.8, my = y + w * 0.15;
  await page.mouse.move(mx, my);
  await page.mouse.down();
  await page.mouse.move(mx + 4, my + 25, { steps: 6 });
  await page.mouse.up();
  r = await ready(page, r);
  await expect(page.locator('.lp-ctx-info')).toHaveText(/^Curve/);
  await page.mouse.dblclick(mx + 4, my + 25);
  r = await ready(page, r);
  await expect(page.locator('.lp-ctx-info')).toHaveText(/^Node/);
  await expect.poll(saved).toBe(48 + 24);
  await page.keyboard.press('e');
  await page.mouse.move(x + w * 0.55, y - 20);
  await page.mouse.down();
  await page.mouse.move(x + w * 0.55, y + 40, { steps: 10 });
  await page.mouse.up();
  await ready(page, r);
  await expect.poll(saved).toBe(48 + 12);
});

test('a middle-button drag moves the view, and Home centres it again', async ({ page, isMobile }) => {
  test.skip(isMobile, 'needs a mouse');
  await openFilled(page);
  await ready(page);
  const before = await pieces(page);
  const box = await lampBox(page);
  const shot = await canvas(page).screenshot();
  await page.mouse.move(box.x + box.mid, box.y + box.height / 2);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(box.x + box.mid - 150, box.y + box.height / 2 + 40, { steps: 6 });
  await page.mouse.up({ button: 'middle' });
  expect((await canvas(page).screenshot()).equals(shot)).toBe(false);
  // Panning changes nothing in the design.
  expect(await pieces(page)).toBe(before);
  await canvas(page).focus();
  await page.keyboard.press('Home');
  await expect(page.getByRole('status').filter({ hasText: 'View centred' })).toBeVisible();
});

test('painting colours a piece; the pattern names the colour, and undo takes it away', async ({ page }) => {
  await openFilled(page);
  const ready0 = await ready(page);
  const tints = () => page.evaluate(() => {
    const raw = localStorage.getItem('sloppify:lamp-panels:design');
    const find = (v) => (v && typeof v === 'object' ? (Array.isArray(v.tints) ? v.tints.length : Object.values(v).map(find).find((x) => x != null)) : null);
    return raw ? find(JSON.parse(raw)) : null;
  });
  await canvas(page).focus();
  await page.keyboard.press('p');
  await page.keyboard.press('[');
  await expect(page.getByRole('status').filter({ hasText: 'Gold glass' })).toBeVisible();
  await canvas(page).focus();
  await page.keyboard.press('Enter');
  const ready1 = await ready(page, ready0);
  await expect.poll(tints).toBeGreaterThan(0);
  await openPanel(page, 'Export');
  await expect(page.locator('.lp-sheet svg text', { hasText: 'Gold' }).first()).toBeAttached();
  await page.keyboard.press('Escape');
  await canvas(page).focus();
  await page.keyboard.press('Control+z');
  await ready(page, ready1);
  await expect.poll(tints).toBe(0);
});

test('any colour can be picked to paint with', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the tool panel is for wide screens; phones use the options sheet');
  await openFilled(page);
  const ready0 = await ready(page);
  await canvas(page).focus();
  await page.keyboard.press('p');
  await page.getByLabel('Any other colour').fill('#c03090');
  await expect(page.getByRole('status').filter({ hasText: 'colour #c03090 glass' })).toBeVisible();
  await canvas(page).focus();
  await page.keyboard.press('Enter');
  await ready(page, ready0);
  await openPanel(page, 'Export');
  await expect(page.locator('.lp-sheet svg text', { hasText: '#c03090' }).first()).toBeAttached();
});

test('the Export stage shows the finished lamp, and Panels brings the editing view back', async ({ page }) => {
  await openFilled(page);
  await ready(page);
  await expect(canvas(page)).toHaveAttribute('data-stage', 'panels');
  await openPanel(page, 'Export');
  await expect(canvas(page)).toHaveAttribute('data-stage', 'export');
  // Where there's no WebGL the panel says so, and the view stays as it was.
  await openPart(page, 'Glass');
  const note = page.getByText('This browser can’t draw the finished lamp');
  await expect.poll(async () => (await canvas(page).getAttribute('data-render')) === 'true' || (await note.isVisible())).toBe(true);
  await openPanel(page, 'Panels');
  await expect(canvas(page)).toHaveAttribute('data-render', 'false');
  await expect(canvas(page)).toHaveAttribute('data-stage', 'panels');
});

test('the pieces to check are listed with the panels, and picking one selects it', async ({ page }) => {
  await openFilled(page);
  let r = await ready(page);
  r = await refill(page, 200, r);
  // A tight limit, so there's something to find.
  await openSection(page, 'flat');
  const limit = page.getByRole('spinbutton', { name: 'Flat within (mm)' });
  await limit.fill('0.2');
  await limit.press('Tab');
  await expect(status(page)).not.toHaveText(/ 0 to check/);
  const item = page.locator('[data-section="check"] .lp-checks button').first();
  await expect(item).toBeVisible();
  const label = (await item.textContent()).match(/^Piece (\w+)/)[1];
  await item.click();
  await expect(page.getByRole('button', { name: 'Select and move (V)' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('status').first()).toHaveText(/off flat/);
  expect(label).toBeTruthy();
});

test('designs save as files and in this browser, and open again', async ({ page }, info) => {
  await openFilled(page);
  let r = await ready(page);
  const n = await pieces(page);
  await openPanel(page, 'Designs');
  await expect(page.getByText('Kept in this browser’s local storage, on this device only.')).toBeVisible();
  const name = page.getByRole('textbox', { name: 'Design name' });
  await name.fill('Test dome');
  await name.press('Tab');
  const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save file' }).click()]);
  expect(d.suggestedFilename()).toBe('test-dome.lamp.json');
  const path = info.outputPath('test-dome.lamp.json');
  await d.saveAs(path);
  const file = JSON.parse(readFileSync(path, 'utf8'));
  expect(file).toMatchObject({ format: 'sloppify-lamp-panels', version: 2, name: 'Test dome' });
  await page.getByRole('button', { name: 'Save in this browser' }).click();
  await expect(page.locator('.lp-designs')).toContainText('Test dome');

  // Something else on the lamp, then the file back.
  r = await refill(page, 90, r);
  expect(await pieces(page)).not.toBe(n);
  await page.locator('.lp-group input[type=file]').setInputFiles(path);
  r = await ready(page, r);
  expect(await pieces(page)).toBe(n);

  // A file from a newer version is refused.
  writeFileSync(info.outputPath('newer.lamp.json'), JSON.stringify({ ...file, version: 99 }));
  await page.locator('.lp-group input[type=file]').setInputFiles(info.outputPath('newer.lamp.json'));
  await expect(page.getByRole('status').first()).toContainText('newer version');

  // Kept in this browser after a reload, and opened from there.
  await page.reload();
  r = await ready(page);
  await openPanel(page, 'Designs');
  await expect(page.locator('.lp-designs')).toContainText('Test dome');
  await expect(page.getByRole('textbox', { name: 'Design name' })).toHaveValue('Test dome');
  await page.getByRole('button', { name: 'Open Test dome' }).click();
  await ready(page, r);
  expect(await pieces(page)).toBe(n);
  await page.getByRole('button', { name: 'Delete Test dome' }).click();
  await page.getByRole('dialog', { name: 'Delete the saved design?' }).getByRole('button', { name: 'Delete' }).click();
  await expect(page.locator('.lp-designs')).toContainText('No designs saved in this browser yet.');
});

test('Start over goes back to a bare dome to sculpt, and Undo brings the lamp back', async ({ page }) => {
  await openFilled(page);
  let r = await ready(page);
  const n = await pieces(page);
  await openPanel(page, 'Sculpt');
  await page.getByRole('button', { name: 'Tulip' }).click();
  r = await ready(page, r);
  await page.getByRole('region', { name: 'Sculpt', exact: true }).or(page.getByRole('tabpanel', { name: 'Sculpt' })).getByRole('button', { name: 'Start over' }).click();
  await page.getByRole('dialog', { name: 'Start over?' }).getByRole('button', { name: 'Start over' }).click();
  r = await ready(page, r);
  await expect(canvas(page)).toHaveAttribute('data-stage', 'sculpt');
  // No lines but the rims: nothing to cut yet.
  await expect(status(page)).toHaveText('No pieces yet');
  await closeSheet(page);
  await page.getByRole('button', { name: 'Undo' }).click();
  r = await ready(page, r);
  await page.getByRole('button', { name: 'Undo' }).click();
  await ready(page, r);
  expect(await pieces(page)).toBe(n);
});

test('the piece holder downloads as STL, whole or for a few segments', async ({ page }) => {
  await openFilled(page);
  await ready(page);
  await openPanel(page, 'Export');
  // In a part of its own: most people don't print one.
  await expect(page.getByRole('button', { name: 'Download the holder (STL)' })).toBeHidden();
  await openSection(page, 'jig');
  const stlOf = async (name) => {
    const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name, exact: true }).click()]);
    const bytes = readFileSync(await d.path());
    return { file: d.suggestedFilename(), size: bytes.length, tris: bytes.readUInt32LE(80) };
  };
  const whole = await stlOf('Download the holder (STL)');
  expect(whole.file).toBe('lamp-jig.stl');
  expect(whole.tris).toBeGreaterThan(1000);
  expect(whole.size).toBe(84 + 50 * whole.tris);
  // Two of the lamp's 6 segments: their pieces, every edge held.
  await expect(page.getByText('Holds the whole lamp, all 6 segments.')).toBeVisible();
  const span = page.getByLabel('Segments to hold');
  await span.fill('2');
  await span.press('Tab');
  await expect(page.getByText('Holds 2 of the 6 segments')).toBeVisible();
  const two = await stlOf('Download the holder (STL)');
  expect(two.file).toBe('lamp-jig-2-of-6.stl');
  expect(two.size).toBe(84 + 50 * two.tris);
  expect(two.tris).toBeGreaterThan(whole.tris / 6);
  expect(two.tris).toBeLessThan(whole.tris * 0.6);
});

test('the holder can be painted: only those pieces are held, kept and undone', async ({ page }) => {
  await openFilled(page);
  await toStage(page, 'Export');
  const held = () => page.evaluate(() => {
    const find = (v) => (v && typeof v === 'object' ? (Array.isArray(v.tints) ? (v.hold || []).length : Object.values(v).map(find).find((x) => x != null)) : null);
    return find(JSON.parse(localStorage.getItem('sloppify:lamp-panels:design')));
  });
  const said = (text) => expect(page.getByRole('status').filter({ hasText: text })).toBeVisible();
  await canvas(page).focus();
  await page.keyboard.press('t');
  await expect(canvas(page)).toHaveAttribute('data-tool', 'hold');
  const box = await lampBox(page);
  await page.mouse.click(box.x + box.mid, box.y + box.height / 2);
  await said('Holder supports 1 painted piece');
  await expect.poll(held).toBe(1);
  // A drag adds the pieces it crosses (from one not painted yet).
  await page.mouse.move(box.x + box.mid, box.y + box.height * 0.62);
  await page.mouse.down();
  await page.mouse.move(box.x + box.mid + 60, box.y + box.height * 0.62, { steps: 8 });
  await page.mouse.up();
  await expect.poll(held).toBeGreaterThan(1);
  const n = await held();
  // The download is those pieces.
  await openPanel(page, 'Export');
  await openSection(page, 'jig');
  await expect(page.getByText(`Holds the pieces you painted (${n}).`)).toBeVisible();
  await expect(page.getByLabel('Segments to hold')).toBeHidden();
  const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download the holder (STL)' }).click()]);
  expect(d.suggestedFilename()).toBe('lamp-jig-painted.stl');
  await closeSheet(page);
  // It's still there after a reload; painting over a held piece takes it out.
  await page.reload();
  await ready(page);
  const again = await lampBox(page);
  await page.mouse.click(again.x + again.mid, again.y + again.height / 2);
  await expect.poll(held).toBe(n - 1);
  await canvas(page).focus();
  await page.keyboard.press('Control+z');
  await expect.poll(held).toBe(n);
  // Cleared, it follows the segments again.
  await openPanel(page, 'Export');
  await openSection(page, 'jig');
  await page.getByRole('tabpanel').getByRole('button', { name: 'Clear the painted pieces' }).click();
  await expect(page.getByText('Holds the whole lamp, all 6 segments.')).toBeVisible();
  await expect.poll(held).toBe(0);
});

test('the pattern prints every page, the first showing where the pieces go', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'only Chromium makes PDFs');
  await page.addInitScript(() => { window.print = () => {}; });
  await openFilled(page);
  await openPanel(page, 'Export');
  await page.getByRole('button', { name: 'Print pattern' }).click();
  const n = await page.locator('.lp-page').count();
  expect(n).toBeGreaterThan(2);
  await expect(page.locator('.lp-page').first()).toContainText('Not to scale');
  for (const format of ['A4', 'Letter']) {
    const pdf = (await page.pdf({ format, preferCSSPageSize: true })).toString('latin1');
    expect(pdf.match(/\/Type\s*\/Page\b/g)).toHaveLength(n);
  }
});

test('a cover page with the lamp or a photo prints first, and is kept', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'only Chromium makes PDFs');
  await page.addInitScript(() => { window.print = () => { window.printed = (window.printed || 0) + 1; }; });
  await openFilled(page);
  await openPanel(page, 'Export');
  await openSection(page, 'cover');
  const sec = page.locator('details[data-section="cover"]');
  await expect(sec.getByLabel('Title')).toBeHidden();
  await sec.getByLabel('Print a cover page first').check();
  await sec.getByLabel('Title').fill('Garden lamp');
  await sec.getByLabel('Author').fill('Kari');
  await sec.getByLabel('Description').fill('For the hall.');
  const preview = sec.getByRole('img', { name: 'Preview of the cover page' });
  await expect(preview).toContainText('Garden lamp');
  await expect(preview.locator('image')).toHaveAttribute('href', /^data:image\/jpeg/);
  // The lamp's picture is lit: not one flat colour.
  const shades = await preview.locator('image').evaluate(async (el) => {
    const img = new Image(); img.src = el.getAttribute('href'); await img.decode();
    const c = document.createElement('canvas'); c.width = c.height = 40;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0, 40, 40);
    const d = x.getImageData(0, 0, 40, 40).data, s = new Set();
    for (let i = 0; i < d.length; i += 4) s.add(d[i] >> 4);
    return s.size;
  });
  expect(shades).toBeGreaterThan(5);
  // A photo in its place.
  await sec.getByText('Your photo', { exact: true }).click();
  const png = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 3000; c.height = 1500; const x = c.getContext('2d'); x.fillStyle = '#c33'; x.fillRect(0, 0, 3000, 1500); return c.toDataURL('image/png').split(',')[1]; });
  await page.locator('.lp-photo-file').setInputFiles({ name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('no') });
  await expect(page.getByRole('status').filter({ hasText: 'couldn’t be opened' })).toHaveCount(1);
  await page.locator('.lp-photo-file').setInputFiles({ name: 'lamp.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await expect(sec.getByRole('button', { name: 'Remove the photo' })).toBeVisible();
  await page.getByRole('button', { name: 'Print pattern' }).click();
  await page.waitForFunction(() => window.printed === 1);
  const cover = page.locator('.lp-page').first();
  await expect(cover).toContainText('Garden lamp');
  await expect(cover).toContainText('Kari · ');
  await expect(cover).toContainText('For the hall.');
  const n = await page.locator('.lp-page').count();
  const pdf = (await page.pdf({ format: 'A4', preferCSSPageSize: true })).toString('latin1');
  expect(pdf.match(/\/Type\s*\/Page\b/g)).toHaveLength(n);
  // Kept over a reload, the photo at most 1400 px.
  await page.waitForTimeout(500);
  await page.reload();
  await ready(page);
  const kept = await page.evaluate(() => ({ p: JSON.parse(localStorage.getItem('sloppify:lamp-panels:cover-photo')), c: JSON.parse(localStorage.getItem('sloppify:lamp-panels:settings')).cover }));
  expect([kept.p.w, kept.p.h]).toEqual([1400, 700]);
  expect(kept.c).toMatchObject({ on: true, picture: 'photo', title: 'Garden lamp', author: 'Kari' });
});

test('the outlines open in svg panels, handed over in the link, with their colours', async ({ page, context }) => {
  await openFilled(page);
  const ready0 = await ready(page);
  const n = await pieces(page);
  // One piece (and its copies) in gold.
  await canvas(page).focus();
  await page.keyboard.press('p');
  await page.keyboard.press('[');
  await canvas(page).focus();
  await page.keyboard.press('Enter');
  await ready(page, ready0);
  await openPanel(page, 'Export');
  await openSection(page, 'outlines');
  const [other] = await Promise.all([context.waitForEvent('page'), page.getByRole('button', { name: 'Open in svg panels' }).click()]);
  await expect(other.getByText(`${n} panels found in the drawing from the link.`)).toBeVisible({ timeout: 20000 });
  await expect(other.getByText('In 1 colour.')).toBeVisible({ timeout: 20000 });
  // The link is cleared once read, so a reload doesn't open it again.
  expect(new URL(other.url()).hash).toBe('');
});

test('from scratch: the pencil draws on a bare lamp, loose ends and all, and Panels tidies them', async ({ page }) => {
  await page.goto('./tools/lamp-panels/');
  let r = await ready(page);
  await canvas(page).focus();
  await page.keyboard.press('w');
  await expect(page.getByRole('button', { name: 'Pencil (W)' })).toHaveAttribute('aria-pressed', 'true');
  const box = await lampBox(page);
  const cx = box.x + box.mid, cy = box.y + box.height * 0.55;
  // A closed loop: a piece (and its copies). Off the mirror line in the
  // middle, so it and its mirror copy don't overlap.
  const lx = cx + box.width * 0.1, w = box.width * 0.03;
  await page.mouse.move(lx + w, cy);
  await page.mouse.down();
  for (let k = 1; k <= 24; k++) await page.mouse.move(lx + w * Math.cos((k * Math.PI) / 12), cy + w * Math.sin((k * Math.PI) / 12));
  await page.mouse.up();
  r = await ready(page, r);
  expect(await pieces(page)).toBeGreaterThan(0);
  const n = await pieces(page);
  // A wavy line ending in nothing: kept while drawing. (Between two mirror
  // lines: across one, it and its copy would close off pieces of their own.)
  const wx = cx + box.width * 0.02;
  await page.mouse.move(wx, cy + 3 * w);
  await page.mouse.down();
  for (let k = 1; k <= 20; k++) await page.mouse.move(wx + (k * w) / 20, cy + 3 * w + 6 * Math.sin(k / 3));
  await page.mouse.up();
  r = await ready(page, r);
  expect(await pieces(page)).toBe(n);
  await openPanel(page, 'Panels');
  const note = page.locator('.lp-loose');
  await expect(note).toContainText('end loose');
  await page.getByRole('button', { name: 'Take away loose lines' }).click();
  await ready(page, r);
  await expect(note).toBeHidden();
  expect(await pieces(page)).toBe(n);
});

for (const scheme of ['light', 'dark']) {
  test(`no accessibility violations (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await openFilled(page);
    await ready(page);
    await expectAccessible(page, `lamp panels, ${scheme}, editor`);
    await openPanel(page, 'Sculpt');
    await expectAccessible(page, `lamp panels, ${scheme}, sculpt`);
    await openPanel(page, 'Draw');
    await expectAccessible(page, `lamp panels, ${scheme}, draw`);
    await openPanel(page, 'Panels');
    await openSection(page, 'show');
    await expectAccessible(page, `lamp panels, ${scheme}, panels`);
    await openPanel(page, 'Export');
    for (const id of ['cover', 'outlines']) await openSection(page, id);
    await page.getByLabel('Print a cover page first').check();
    await expect(page.getByRole('img', { name: 'Cutting pattern' })).toBeVisible();
    await expectAccessible(page, `lamp panels, ${scheme}, export pattern`);
    await openPart(page, 'Glass');
    await expectAccessible(page, `lamp panels, ${scheme}, export glass`);
    for (const id of ['jigmore', 'cut']) await openSection(page, id);
    await expect(page.getByLabel('Rib width (mm)')).toBeVisible();
    await expectAccessible(page, `lamp panels, ${scheme}, export holder`);
  });
}

// Real touches, through Chromium's own input (Playwright only has taps).
async function fingers(page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, ...pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  const mix = (a, b, f) => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  return {
    async down(...pts) { for (let i = 1; i <= pts.length; i++) await send('touchStart', ...pts.slice(0, i)); },
    async move(from, to) { for (let k = 1; k <= 8; k++) await send('touchMove', ...from.map((a, i) => mix(a, to[i], k / 8))); },
    // Lifts one finger (its place in the list), or all.
    async up(i, at) {
      if (i === undefined) await send('touchEnd');
      else await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [{ x: at[0], y: at[1], id: i }] });
    },
    async drag(a, b) { await this.down(a); await this.move([a], [b]); await this.up(); },
  };
}
const shot = async (page) => { await page.evaluate(() => new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(r)); })); return (await canvas(page).screenshot()).toString('base64'); };
const savedLines = (page) => page.evaluate(() => {
  const find = (v) => (v && typeof v === 'object' ? (Array.isArray(v.edges) ? v.edges.length : Object.values(v).map(find).find((q) => q != null)) : null);
  return find(JSON.parse(localStorage.getItem('sloppify:lamp-panels:design')));
});
const tapTool = (page, k) => page.locator(`.lp-tool[data-tool="${k}"]`).tap();

test('touch: the pen aims, and the point goes down on lifting', async ({ page, isMobile, browserName }) => {
  test.skip(!isMobile || browserName !== 'chromium', 'real touches need Chromium on a phone');
  await page.goto('./tools/lamp-panels/');
  const r = await ready(page);
  await toStage(page, 'Draw');
  await tapTool(page, 'draw');
  const box = await lampBox(page), x = box.x + box.mid, y = box.y + box.height * 0.55, f = await fingers(page), said = page.getByRole('status').first();
  await f.down([x + 35, y + 30]);
  // Within a finger's reach of the axis in the middle, it snaps to it.
  await f.move([[x + 35, y + 30]], [[x - 26, y]]);
  await expect(canvas(page)).toHaveAttribute('data-snap', 'axis');
  await expect(page.locator('.lp-pen').first()).toBeHidden();
  await f.up();
  await expect(said).toHaveText('1 points');
  await f.drag([x + 60, y + 70], [x + 50, y + 40]);
  await expect(said).toHaveText('2 points');
  // From the last point, a drag bends; a tap on it finishes.
  await f.drag([x + 50, y + 40], [x + 70, y + 10]);
  await expect(said).toHaveText(/Smooth node/);
  await f.down([x + 50, y + 40]);
  await f.up();
  await ready(page, r);
  await expect.poll(() => savedLines(page)).toBeGreaterThan(48);
});

test('touch: a pinch moves only the view, and nothing once a finger lifts', async ({ page, isMobile, browserName }) => {
  test.skip(!isMobile || browserName !== 'chromium', 'real touches need Chromium on a phone');
  await page.goto('./tools/lamp-panels/');
  await ready(page);
  const box = await lampBox(page), x = box.x + box.mid, y = box.y + box.height * 0.5, f = await fingers(page);
  for (const [stage, tools] of [['Draw', ['draw', 'pencil', 'stamp', 'fill', 'open', 'erase', 'select']], ['Export', ['paint', 'hold']]]) {
    await toStage(page, stage);
    for (const k of tools) {
      await tapTool(page, k);
      const lines = (await savedLines(page)) ?? 48, was = await shot(page);
      const a = [x - 40, y], b = [x + 40, y], a2 = [x - 80, y], b2 = [x + 80, y];
      await f.down(a, b);
      await f.move([a, b], [a2, b2]);
      const zoomed = await shot(page);
      expect(zoomed, `${k} zooms`).not.toBe(was);
      await f.up(1, b2);
      await f.move([a2], [[x + 30, y + 60]]);
      expect(await shot(page), `${k}: the finger left does nothing`).toBe(zoomed);
      await f.up();
      expect((await savedLines(page)) ?? 48, `${k} left nothing`).toBe(lines);
      await expect(page.locator('.lp-pen').first()).toBeHidden();
      await page.getByRole('button', { name: 'Centre the view' }).tap();
      await expect(page.getByRole('button', { name: 'Centre the view' }), `${k} centred`).toBeHidden();
    }
  }
});

test('a pencil line that leaves the lamp stops at its edge', async ({ page, isMobile }) => {
  await page.goto('./tools/lamp-panels/');
  let r = await ready(page);
  await toStage(page, 'Draw');
  await openPanel(page, 'Draw');
  const repeat = page.getByRole('spinbutton', { name: 'Repeat around' });
  await repeat.fill('1');
  await repeat.press('Tab');
  await page.getByRole('checkbox', { name: 'Mirror' }).uncheck();
  if (isMobile) await closeSheet(page); else await page.keyboard.press('Escape');
  await page.locator('.lp-tool[data-tool="pencil"]').click();
  const box = await lampBox(page), x = box.x + box.mid, y = box.y + box.height * 0.5, out = Math.min(box.width / 2 - 4, box.height * 0.6);
  // Out over the right edge, up, over the top to the left, and back on.
  await page.mouse.move(x + 60, y);
  await page.mouse.down();
  for (const [a, b] of [[out, y], [out, box.y + 8], [-out, box.y + 8], [-out, y], [-60, y]]) await page.mouse.move(x + a, b, { steps: 12 });
  await page.mouse.up();
  r = await ready(page, r);
  // Two short lines: what was off the lamp added nothing.
  await expect.poll(() => savedLines(page)).toBeGreaterThan(48);
  expect(await savedLines(page)).toBeLessThan(56);
});

test('touch: a node wins over the curve by it, and a line is picked anywhere along it', async ({ page, isMobile, browserName }) => {
  test.skip(!isMobile || browserName !== 'chromium', 'real touches need Chromium on a phone');
  await page.goto('./tools/lamp-panels/');
  let r = await ready(page);
  await toStage(page, 'Draw');
  await tapTool(page, 'draw');
  const box = await lampBox(page), x = box.x + box.mid, y = box.y + box.height * 0.5, f = await fingers(page), info = page.locator('.lp-ctx-info');
  const tap = async (a, b) => { await f.down([a, b]); await f.up(); };
  await tap(x + 22, y + 90);
  await tap(x + 60, y);
  await tap(x + 60, y);
  r = await ready(page, r);
  await tapTool(page, 'select');
  // Its middle, on the shade: selected, then bent.
  await tap(x + 42, y + 45);
  await expect(info).toHaveText(/^Line/);
  await f.drag([x + 42, y + 45], [x + 62, y + 50]);
  r = await ready(page, r);
  await expect(info).toHaveText(/^Curve/);
  // With the curve selected, a drag on its end moves the node.
  await f.drag([x + 58, y + 3], [x + 70, y - 25]);
  await ready(page, r);
  await expect(info).toHaveText(/^Node/);
});

test('Export has no tools that change lines', async ({ page }) => {
  await openFilled(page);
  await toStage(page, 'Export');
  await expect(page.locator('.lp-tool[data-tool]:visible')).toHaveCount(3);
  await expect(canvas(page)).toHaveAttribute('data-tool', 'look');
  await expect.poll(() => savedLines(page)).toBeGreaterThan(100);
  const lines = await savedLines(page), box = await lampBox(page);
  // A click highlights a piece; Delete and a drag leave the lines alone.
  await page.mouse.click(box.x + box.mid, box.y + box.height / 2);
  await expect(page.getByRole('status').first()).toHaveText(/^Piece/);
  await page.keyboard.press('Delete');
  await page.mouse.move(box.x + box.mid, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.mid + 60, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('.lp-ctx')).toBeHidden();
  expect(await savedLines(page)).toBe(lines);
});

// What's drawn, as saved: its lines and nodes, without the rims'.
const drawn = (page) => page.evaluate(() => {
  const find = (v) => (v && typeof v === 'object' ? (Array.isArray(v.edges) ? v : Object.values(v).map(find).find((q) => q)) : null);
  const n = find(JSON.parse(localStorage.getItem('sloppify:lamp-panels:design'))), rim = (i) => n.nodes[i][2];
  // (Saved a moment after the first line: not there yet, so ask again.)
  if (!n) return 'nothing saved yet';
  return `${n.edges.filter(([a, b]) => rim(a) < 0 || rim(a) !== rim(b)).length} lines, ${n.nodes.filter((q) => q[2] < 0).length} nodes`;
});

test('Draw: lines cross without a node; loose ends join, and deleting tidies up', async ({ page, isMobile }) => {
  test.skip(isMobile, 'a mouse; touch has its own test');
  await page.addInitScript(() => { if (!localStorage.getItem('sloppify:lamp-panels:settings')) localStorage.setItem('sloppify:lamp-panels:settings', JSON.stringify({ sym: { n: 1, mirror: false } })); });
  await page.goto('./tools/lamp-panels/');
  await ready(page);
  await toStage(page, 'Draw');
  const box = await lampBox(page), x = box.x + box.mid, y = box.y + box.height / 2;
  const line = async (...pts) => {
    await page.keyboard.press('d');
    for (const [a, b] of pts) await page.mouse.click(x + a, y + b);
    await page.keyboard.press('Enter');
  };
  const drag = async ([a, b], [c, d]) => {
    await page.mouse.move(x + a, y + b);
    await page.mouse.down();
    await page.mouse.move(x + c, y + d, { steps: 6 });
  };
  await canvas(page).focus();
  await line([30, -90], [30, 110]);
  await line([-40, 0], [100, 0]);
  await expect.poll(() => drawn(page)).toBe('2 lines, 4 nodes');
  await page.keyboard.press('v');
  // A double-click where they cross joins them; deleting that node parts them.
  await page.mouse.dblclick(x + 33, y + 4);
  await expect.poll(() => drawn(page)).toBe('4 lines, 5 nodes');
  await page.keyboard.press('Delete');
  await expect.poll(() => drawn(page)).toBe('2 lines, 4 nodes');
  // An end dropped on another node joins it.
  await drag([100, 0], [30, 110]);
  await expect(canvas(page)).toHaveAttribute('data-snap', 'node');
  await page.mouse.up();
  await expect.poll(() => drawn(page)).toBe('2 lines, 3 nodes');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Escape');
  await expect.poll(() => drawn(page)).toBe('2 lines, 4 nodes');
  // Dropped on the line it cuts it in two; deleting its line heals that.
  await drag([100, 0], [34, 60]);
  await expect(canvas(page)).toHaveAttribute('data-snap', 'line');
  await page.mouse.up();
  await expect.poll(() => drawn(page)).toBe('3 lines, 4 nodes');
  await page.keyboard.press('Escape');
  await page.mouse.click(x - 20, y + 12);
  await page.keyboard.press('Delete');
  await expect.poll(() => drawn(page)).toBe('1 lines, 2 nodes');
});

test('touch: a loose end dropped on a node joins it', async ({ page, isMobile, browserName }) => {
  test.skip(!isMobile || browserName !== 'chromium', 'real touches need Chromium on a phone');
  await page.addInitScript(() => localStorage.setItem('sloppify:lamp-panels:settings', JSON.stringify({ sym: { n: 1, mirror: false } })));
  await page.goto('./tools/lamp-panels/');
  await ready(page);
  await toStage(page, 'Draw');
  const box = await lampBox(page), x = box.x + box.mid, y = box.y + box.height * 0.5, f = await fingers(page);
  const tap = async (a, b) => { await f.down([a, b]); await f.up(); };
  await tapTool(page, 'draw');
  for (const [p, q] of [[[20, -20], [20, 80]], [[-60, 30], [90, 30]]]) {
    await tap(x + p[0], y + p[1]);
    await tap(x + q[0], y + q[1]);
    await tap(x + q[0], y + q[1]);
  }
  await expect.poll(() => drawn(page)).toBe('2 lines, 4 nodes');
  await tapTool(page, 'select');
  await f.down([x + 90, y + 30]);
  await f.move([[x + 90, y + 30]], [[x + 22, y + 76]]);
  await f.up();
  await expect.poll(() => drawn(page)).toBe('2 lines, 3 nodes');
});

test('Draw: the glass is worked out when a drag ends, not on every move', async ({ page, isMobile }) => {
  test.skip(isMobile, 'a mouse drag');
  await page.addInitScript(() => {
    localStorage.setItem('sloppify:lamp-panels:settings', JSON.stringify({ sym: { n: 1, mirror: false } }));
    window.jobs = 0;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (...a) { window.jobs++; return post.apply(this, a); };
  });
  await page.goto('./tools/lamp-panels/');
  let r = await ready(page);
  await toStage(page, 'Draw');
  const box = await lampBox(page), x = box.x + box.mid, y = box.y + box.height * 0.5;
  await page.keyboard.press('d');
  await page.mouse.click(x - 60, y);
  await page.mouse.click(x + 60, y + 30);
  await page.keyboard.press('Enter');
  r = await ready(page, r);
  await page.keyboard.press('v');
  const jobs = () => page.evaluate(() => window.jobs);
  const before = await jobs();
  await page.mouse.move(x + 60, y + 30);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) { await page.mouse.move(x + 60 + i * 2, y + 30 + i * 3); await page.waitForTimeout(20); }
  expect(await jobs()).toBe(before);
  await page.mouse.up();
  r = await ready(page, r);
  expect(await jobs()).toBeGreaterThan(before);
  // An erase stroke that takes nothing leaves the result ready too.
  await page.keyboard.press('e');
  await page.mouse.move(x - 20, y - 90);
  await page.mouse.down();
  await page.mouse.move(x + 20, y - 95, { steps: 4 });
  await page.mouse.up();
  await ready(page);
});

test('a cross-section shows the glass in the holder, with the gaps measured', async ({ page, isMobile }) => {
  await openFilled(page);
  await ready(page);
  await openPanel(page, 'Export');
  await openSection(page, 'jig');
  await openSection(page, 'cut');
  const cut = page.locator('details[data-section="cut"]'), drawing = cut.getByRole('img', { name: /^Cross-section/ });
  await expect(drawing).toBeVisible();
  const where = cut.locator('.lp-cut-where');
  await expect(where).toContainText('Line 1 of');
  const first = await drawing.innerHTML();
  await cut.getByRole('button', { name: 'Next line' }).click();
  await expect(where).toContainText('Line 2 of');
  await expect.poll(() => drawing.innerHTML()).not.toBe(first);
  await expect(cut.getByText('Between the pieces')).toBeVisible();
  // Along the line, and closer.
  const second = await drawing.innerHTML();
  await cut.getByLabel('Along the line').fill('40');
  await expect.poll(() => drawing.innerHTML()).not.toBe(second);
  await cut.getByLabel('Width shown').fill('6');
  await expect(drawing).toHaveAttribute('viewBox', '0 0 6 4.5');
  // It follows the holder's settings, staying on its line.
  const before = await drawing.innerHTML(), label = await where.textContent();
  const tol = page.getByLabel('Tolerance (mm)');
  await tol.fill('0.5');
  await tol.press('Tab');
  await expect.poll(() => drawing.innerHTML()).not.toBe(before);
  await expect(where).toContainText(label.replace(/^.*(between|edge of)/, ''));
  // A click on the lamp moves it there.
  if (isMobile) return;
  const at = await where.textContent(), box = await lampBox(page);
  for (const f of [0.3, 0.45, 0.6, 0.7]) {
    await page.mouse.click(box.x + box.mid, box.y + box.height * f);
    if ((await where.textContent()) !== at) break;
  }
  await expect(where).not.toHaveText(at);
});

test('Export shows one part at a time, and remembers which', async ({ page, isMobile }) => {
  await openFilled(page);
  await ready(page);
  await openPanel(page, 'Export');
  const download = page.getByRole('button', { name: 'Download pattern (SVG)' }), holder = page.getByRole('button', { name: 'Download the holder (STL)' }), gap = page.getByLabel('Gap between pieces (mm)');
  await expect(download).toBeInViewport();
  await expect(holder).toBeHidden();
  await openPart(page, 'Holder');
  await expect(holder).toBeVisible();
  await expect(download).toBeHidden();
  // With the arrow keys too (not past the ends: WebKit doesn't go round).
  const part = (name) => page.getByRole('radio', { name });
  await part('Holder').press('ArrowLeft');
  await expect(download).toBeVisible();
  await part('Pattern').press('ArrowLeft');
  await expect(gap).toBeVisible();
  await part('Glass').press('ArrowRight');
  await part('Pattern').press('ArrowRight');
  await expect(holder).toBeVisible();
  // The switch stays in sight further down.
  await openSection(page, 'jigmore');
  await openSection(page, 'cut');
  await page.getByLabel('Width shown').scrollIntoViewIfNeeded();
  await expect(page.getByRole('group', { name: 'What to export' })).toBeInViewport({ ratio: 0.9 });
  await page.reload();
  await ready(page);
  await openPanel(page, 'Export');
  await expect(holder).toBeVisible();
  if (isMobile) return;
  // The Holder tool brings up its settings.
  await openPart(page, 'Pattern');
  await canvas(page).focus();
  await page.getByRole('button', { name: /^Paint which pieces the holder supports/ }).click();
  await expect(holder).toBeVisible();
});
