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
const status = (page) => page.getByRole('status').filter({ hasText: /pieces|No panels/ });

// The panels are worked out in a worker; data-ready changes with every result.
async function ready(page, previous) {
  await expect(canvas(page)).toHaveAttribute('data-ready', previous === undefined ? /\d+/ : new RegExp(`^(?!${previous}$)\\d+$`), { timeout: 20000 });
  return canvas(page).getAttribute('data-ready');
}
const pieces = async (page) => Number((await status(page).textContent()).match(/^(\d+) pieces/)[1]);

test('opens on a panelled dome', async ({ page }) => {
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
  await page.keyboard.press('Enter');
  const second = await ready(page, first);
  await expect(status(page)).not.toHaveText(before);
  await page.keyboard.press('Control+z');
  await ready(page, second);
  await expect(status(page)).toHaveText(before);
  await expect(page.getByRole('button', { name: 'Redo' })).toBeEnabled();
});

test('clicking the lamp stamps a panel', async ({ page }) => {
  await page.goto('./tools/lamp-panels/');
  const first = await ready(page);
  const before = await status(page).textContent();
  const box = await canvas(page).boundingBox();
  await canvas(page).click({ position: { x: box.width / 2, y: box.height / 2 } });
  await ready(page, first);
  await expect(status(page)).not.toHaveText(before);
});

test('the design is kept across reloads', async ({ page }) => {
  await page.goto('./tools/lamp-panels/');
  const first = await ready(page);
  await canvas(page).focus();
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
  await page.getByRole('tab', { name: 'Shape' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Shape' })).toBeVisible();
  await page.getByRole('button', { name: 'Drum' }).click();
  await ready(page, first);
  await expect(page.getByRole('group', { name: 'Profile, top opening to bottom rim' })).toBeVisible();
});

test('the pattern tab shows the cutting pattern and downloads it', async ({ page }) => {
  await page.goto('./tools/lamp-panels/');
  await ready(page);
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
  await page.getByRole('tab', { name: 'Panels' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Shape' })).toBeFocused();
  await expect(page.getByRole('tab', { name: 'Shape' })).toHaveAttribute('aria-selected', 'true');
});

test('the glass thickness view can be switched off and is remembered', async ({ page }) => {
  await page.goto('./tools/lamp-panels/');
  await ready(page);
  const box = page.getByRole('checkbox', { name: 'Show the glass thickness and the gaps' });
  await expect(box).toBeChecked();
  await box.uncheck();
  await page.reload();
  await ready(page);
  await expect(page.getByRole('checkbox', { name: 'Show the glass thickness and the gaps' })).not.toBeChecked();
});

for (const scheme of ['light', 'dark']) {
  test(`no accessibility violations (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('./tools/lamp-panels/');
    await ready(page);
    await expectAccessible(page, `lamp panels, ${scheme}, panels tab`);
    await page.getByRole('tab', { name: 'Shape' }).click();
    await expectAccessible(page, `lamp panels, ${scheme}, shape tab`);
    await page.getByRole('tab', { name: 'Pattern' }).click();
    await expect(page.getByRole('img', { name: 'Cutting pattern' })).toBeVisible();
    await expectAccessible(page, `lamp panels, ${scheme}, pattern tab`);
  });
}
