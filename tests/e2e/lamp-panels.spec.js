// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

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
// Phones keep the settings in the options sheet.
async function openOptions(page) {
  const more = page.getByRole('button', { name: 'Options' });
  if (await more.isVisible()) await more.click();
}
const pieces = async (page) => Number((await status(page).textContent()).match(/^(\d+) pieces/)[1]);

test('opens on a dome covered in lead lines', async ({ page }) => {
  await page.goto('./tools/lamp-panels/');
  await ready(page);
  await expect(status(page)).toHaveText(/^\d+ pieces, \d+ different shapes, \d+ to check$/);
  expect(await pieces(page)).toBeGreaterThan(20);
});

test('keyboard: Enter stamps at the centre mark, Ctrl+Z undoes it', async ({ page }) => {
  await page.goto('./tools/lamp-panels/');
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
  await page.goto('./tools/lamp-panels/');
  const first = await ready(page);
  const before = await status(page).textContent();
  await page.keyboard.press('s');
  const box = await canvas(page).boundingBox();
  await canvas(page).click({ position: { x: box.width / 2, y: box.height / 2 } });
  await ready(page, first);
  await expect(status(page)).not.toHaveText(before);
});

test('the design is kept across reloads', async ({ page }) => {
  await page.goto('./tools/lamp-panels/');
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
  await page.goto('./tools/lamp-panels/');
  const first = await ready(page);
  await openOptions(page);
  await page.getByRole('tab', { name: 'Shape' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Shape' })).toBeVisible();
  await page.getByRole('button', { name: 'Drum' }).click();
  await ready(page, first);
  await expect(page.getByRole('group', { name: 'Profile, top opening to bottom rim' })).toBeVisible();
});

test('the pattern tab shows the cutting pattern and downloads it', async ({ page }) => {
  await page.goto('./tools/lamp-panels/');
  await ready(page);
  await openOptions(page);
  await page.getByRole('tab', { name: 'Pattern' }).click();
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

test('tabs work with the arrow keys', async ({ page }) => {
  await page.goto('./tools/lamp-panels/');
  await openOptions(page);
  await page.getByRole('tab', { name: 'Panels' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Shape' })).toBeFocused();
  await expect(page.getByRole('tab', { name: 'Shape' })).toHaveAttribute('aria-selected', 'true');
});

test('the glass thickness view can be switched off and is remembered', async ({ page }) => {
  await page.goto('./tools/lamp-panels/');
  await ready(page);
  await openOptions(page);
  const box = page.getByRole('checkbox', { name: 'Show the glass thickness and the gaps' });
  await expect(box).toBeChecked();
  await box.uncheck();
  await page.reload();
  await ready(page);
  await openOptions(page);
  await expect(page.getByRole('checkbox', { name: 'Show the glass thickness and the gaps' })).not.toBeChecked();
});

test('keyboard shortcuts pick tools and list themselves', async ({ page }) => {
  await page.goto('./tools/lamp-panels/');
  await ready(page);
  await canvas(page).focus();
  await page.keyboard.press('v');
  await expect(page.getByRole('button', { name: 'Select and move (V)' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('d');
  await expect(page.getByRole('button', { name: 'Draw lines (D)' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('?');
  const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(dialog).toBeVisible();
  await expectAccessible(page, 'lamp panels, shortcuts');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('a piece can be selected, pushed out and deleted from the keyboard', async ({ page }) => {
  await page.goto('./tools/lamp-panels/');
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
  await page.keyboard.press('Delete');
  await ready(page, id);
  await expect(bar).toBeHidden();
  await expect(status(page)).not.toHaveText(before);
});

// The whole point of lead lines: dragging moves things, it never adds,
// removes or breaks pieces.
test('dragging moves the lines but keeps every piece', async ({ page }) => {
  await page.goto('./tools/lamp-panels/');
  let id = await ready(page);
  const n = await pieces(page);
  await page.keyboard.press('v');
  const box = await canvas(page).boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height * 0.55;
  for (const [dx, dy] of [[60, 10], [-80, 40], [10, -90]]) {
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    for (let k = 1; k <= 8; k++) await page.mouse.move(cx + (dx * k) / 8, cy + (dy * k) / 8);
    await page.mouse.up();
    id = await ready(page, id);
    await expect(status(page)).toHaveText(new RegExp(`^${n} pieces, `));
  }
  await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled();
  // Stretched pieces may come out not quite flat, but never with needle
  // points or inside corners too tight to cut.
  await openOptions(page);
  await page.getByRole('tab', { name: 'Pattern' }).click();
  await expect(page.locator('.lp-checks')).not.toContainText(/sharp|too tight/);
});

test('sculpting pushes the shape out, and undo takes it back', async ({ page }) => {
  await page.goto('./tools/lamp-panels/');
  let id = await ready(page);
  await canvas(page).focus();
  await page.keyboard.press('b');
  await expect(page.getByRole('button', { name: 'Sculpt the shape (B)' })).toHaveAttribute('aria-pressed', 'true');
  const box = await canvas(page).boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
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
  await page.goto('./tools/lamp-panels/');
  await ready(page);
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

test('a piece can be filled with smaller pieces', async ({ page }) => {
  await page.goto('./tools/lamp-panels/');
  const first = await ready(page);
  const n = await pieces(page);
  await page.keyboard.press('f');
  await expect(page.getByRole('button', { name: 'Fill a piece (F)' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('[');
  await page.keyboard.press('[');
  await page.keyboard.press('[');
  await page.keyboard.press('[');
  const box = await canvas(page).boundingBox();
  await canvas(page).click({ position: { x: box.width / 2, y: box.height * 0.55 } });
  await ready(page, first);
  expect(await pieces(page)).toBeGreaterThan(n);
});

test('stamping a hole leaves no glass there', async ({ page }) => {
  await page.goto('./tools/lamp-panels/');
  await ready(page);
  await page.keyboard.press('s');
  await page.keyboard.press('h');
  const status = page.locator('#lp-status, [role=status]').first();
  await expect(status).toContainText('cut holes');
  const box = await canvas(page).boundingBox();
  await canvas(page).click({ position: { x: box.width / 2, y: box.height * 0.55 } });
  await expect(status).toContainText('pieces');
  await page.keyboard.press('v');
  await canvas(page).click({ position: { x: box.width / 2, y: box.height * 0.55 } });
  await expect(page.locator('.lp-ctx-info')).toContainText('Hole');
  await page.keyboard.press('h');
  await expect(page.locator('.lp-ctx-info')).toContainText('Piece');
});

test('several things can be selected and deleted together', async ({ page, isMobile }) => {
  await page.goto('./tools/lamp-panels/');
  await ready(page);
  await page.keyboard.press('v');
  const box = await canvas(page).boundingBox();
  await canvas(page).click({ position: { x: box.width / 2, y: box.height * 0.55 } });
  if (isMobile) {
    const more = page.getByRole('button', { name: /Select more/ });
    await more.click();
    await expect(more).toHaveAttribute('aria-pressed', 'true');
    await canvas(page).click({ position: { x: box.width / 2, y: box.height * 0.7 } });
  } else {
    await canvas(page).click({ position: { x: box.width / 2, y: box.height * 0.7 }, modifiers: ['ControlOrMeta'] });
  }
  await expect(page.locator('.lp-ctx-info')).toHaveText('2 selected');
  await expectAccessible(page, 'lamp panels, several selected');
  await page.getByRole('button', { name: /^Delete/ }).click();
  await expect(page.locator('.lp-ctx')).toBeHidden();
});

test('an outline can be drawn point by point', async ({ page }) => {
  await page.goto('./tools/lamp-panels/');
  const first = await ready(page);
  const before = await status(page).textContent();
  await canvas(page).focus();
  await page.keyboard.press('d');
  const box = await canvas(page).boundingBox();
  const cx = box.width / 2, cy = box.height / 2, r = Math.min(box.width, box.height) * 0.1;
  for (const [x, y] of [[-r, -r], [r, -r], [r, r], [-r, r], [-r, -r]]) await canvas(page).click({ position: { x: cx + x, y: cy + y } });
  await ready(page, first);
  await expect(status(page)).not.toHaveText(before);
});

test('an outline can be drawn as a curve', async ({ page, isMobile }) => {
  await page.goto('./tools/lamp-panels/');
  const first = await ready(page);
  await canvas(page).focus();
  await page.keyboard.press('d');
  await openOptions(page);
  await page.getByRole('radio', { name: 'Curves' }).check();
  await expect(page.getByRole('radio', { name: 'Curves' })).toBeChecked();
  if (isMobile) await page.keyboard.press('Escape');
  const box = await canvas(page).boundingBox();
  const cx = box.width / 2, cy = box.height * 0.55, r = Math.min(box.width, box.height) * 0.12;
  for (let k = 0; k < 6; k++) {
    const a = (k * Math.PI) / 3;
    await canvas(page).click({ position: { x: cx + r * Math.cos(a), y: cy + r * 0.8 * Math.sin(a) } });
  }
  await canvas(page).click({ position: { x: cx + r, y: cy } });
  await ready(page, first);
  await expect(status(page)).toContainText('pieces');
  await page.reload();
  await ready(page);
  await openOptions(page);
  await expect(page.getByRole('radio', { name: 'Curves' })).toBeChecked();
});

for (const scheme of ['light', 'dark']) {
  test(`no accessibility violations (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('./tools/lamp-panels/');
    await ready(page);
    await expectAccessible(page, `lamp panels, ${scheme}, editor`);
    await openOptions(page);
    await expectAccessible(page, `lamp panels, ${scheme}, panels tab`);
    await page.getByRole('tab', { name: 'Shape' }).click();
    await expectAccessible(page, `lamp panels, ${scheme}, shape tab`);
    await page.getByRole('tab', { name: 'Pattern' }).click();
    await expect(page.getByRole('img', { name: 'Cutting pattern' })).toBeVisible();
    await expectAccessible(page, `lamp panels, ${scheme}, pattern tab`);
  });
}
