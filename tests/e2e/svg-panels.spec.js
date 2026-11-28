// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { trackExternalRequests, markNoticeSeen, expectAccessible } from './helpers.js';

let external;
test.beforeEach(async ({ page, baseURL }) => {
  external = trackExternalRequests(page, baseURL);
  await markNoticeSeen(page);
  await page.goto('./tools/svg-panels/');
});
test.afterEach(() => { expect(external, 'requests outside the site').toEqual([]); });

const status = (page) => page.locator('.sp-status');
const grid = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 90 90">
<g fill="none" stroke="#000" stroke-width="2"><rect width="90" height="90"/>
<path d="M30 -4V94M60 -4V94"/><g transform="rotate(90 45 45)"><path d="M30 -4V94M60 -4V94"/></g></g></svg>`);

async function downloadSvg(page) {
  const wait = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download SVG' }).click();
  const download = await wait;
  return { name: download.suggestedFilename(), text: await readFile(await download.path(), 'utf8') };
}

test('a drawing with crossing strokes becomes one path per panel', async ({ page }) => {
  await page.locator('input.sp-file').setInputFiles({ name: 'grid.svg', mimeType: 'image/svg+xml', buffer: grid });
  await expect(status(page)).toHaveText('9 panels found in grid.svg.');
  await expect(page.getByRole('img', { name: 'The drawing as 9 filled panels' })).toBeVisible();
  const { name, text } = await downloadSvg(page);
  expect(name).toBe('grid-panels.svg');
  expect(text.match(/<path /g)).toHaveLength(9);
  expect(text).toContain('viewBox="1 1 88 88"');
  expect(text).not.toContain('stroke-width');
});

test('the example works and settings change the result', async ({ page }) => {
  await page.getByRole('button', { name: 'Try an example' }).click();
  await expect(status(page)).toHaveText('7 panels found in example.svg.');
  await page.getByRole('button', { name: 'one grey' }).click();
  await expect(page.getByRole('button', { name: 'one grey' })).toHaveAttribute('aria-pressed', 'true');
  await expect(status(page)).toHaveText('7 panels found in example.svg.');
  const { text } = await downloadSvg(page);
  expect(text.match(/fill="#d9d9d9"/g)).toHaveLength(7);
  // Settings are remembered.
  await page.reload();
  await expect(page.getByRole('button', { name: 'one grey' })).toHaveAttribute('aria-pressed', 'true');
});

test('sheets: panels are laid out on cutting-mat sized sheets, one group per sheet', async ({ page }) => {
  // The grid is 90 mm square: nine 30 mm cells, each about 28 mm inside its lines.
  const mmGrid = Buffer.from(grid.toString().replace('viewBox="0 0 90 90"', 'viewBox="0 0 90 90" width="90mm" height="90mm"'));
  await page.locator('input.sp-file').setInputFiles({ name: 'grid.svg', mimeType: 'image/svg+xml', buffer: mmGrid });
  await expect(status(page)).toHaveText('9 panels found in grid.svg.');
  await page.getByRole('button', { name: 'sheets', exact: true }).click();
  await expect(page.getByLabel('Drawing width, millimetres')).toHaveValue('88');
  for (const [label, value] of [['Sheet width', '70'], ['Sheet height', '70'], ['Margin', '0'], ['Spacing', '1']]) {
    await page.getByLabel(`${label}, millimetres`).fill(value);
  }
  await expect(status(page)).toHaveText(/^9 panels on \d sheets\.$/, { timeout: 15000 });
  await expect(page.locator('.sp-summary li').first()).toContainText('Sheet 1: 4 panels, in the original layout.');
  const { name, text } = await downloadSvg(page);
  expect(name).toBe('grid-sheets.svg');
  expect(text).toContain('<g id="sheet-1">');
  expect(text).toContain('<g id="sheet-2">');
  expect(text.match(/<path /g)).toHaveLength(9);
  expect(text).toMatch(/height="70mm"/);
  // Settings are remembered, in the chosen unit.
  await page.getByRole('button', { name: 'cm', exact: true }).click();
  await expect(page.getByLabel('Sheet width, centimetres')).toHaveValue('7');
  await page.reload();
  await expect(page.getByRole('button', { name: 'sheets', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Sheet width, centimetres')).toHaveValue('7');
});

test('files that are not drawings get a clear message', async ({ page }) => {
  const input = page.locator('input.sp-file');
  await input.setInputFiles({ name: 'notes.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('not xml <') });
  await expect(status(page)).toHaveText('notes.svg could not be read as an SVG file.');
  await expect(page.getByRole('button', { name: 'Download SVG' })).toBeDisabled();
  await input.setInputFiles({ name: 'open.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0L10 10"/></svg>') });
  await expect(status(page)).toContainText('No closed areas found in open.svg.');
});

test('on narrow screens one preview shows at a time', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 1000) >= 880, 'narrow layout only');
  await page.getByRole('button', { name: 'Try an example' }).click();
  await expect(page.getByRole('img', { name: /filled panels/ })).toBeVisible();
  await expect(page.getByRole('img', { name: 'The drawing as opened' })).toBeHidden();
  await page.getByRole('button', { name: 'drawing', exact: true }).click();
  await expect(page.getByRole('img', { name: 'The drawing as opened' })).toBeVisible();
});

test('accessible in light and dark mode, empty and with a result', async ({ page }) => {
  await expectAccessible(page, 'empty, light');
  await page.getByRole('button', { name: 'Try an example' }).click();
  await expect(status(page)).toHaveText('7 panels found in example.svg.');
  await expectAccessible(page, 'result, light');
  await page.getByRole('button', { name: 'sheets', exact: true }).click();
  await expect(status(page)).toHaveText(/sheet/);
  await expectAccessible(page, 'sheets, light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectAccessible(page, 'result, dark');
});
