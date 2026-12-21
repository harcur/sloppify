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
  await expect(page.getByRole('img', { name: 'All panels: 9 panels to cut' })).toBeVisible();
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

test('colours: paint panels, step through each colour, download one colour', async ({ page }) => {
  await page.locator('input.sp-file').setInputFiles({ name: 'grid.svg', mimeType: 'image/svg+xml', buffer: grid });
  await expect(status(page)).toHaveText('9 panels found in grid.svg.');
  await page.getByRole('button', { name: 'colours', exact: true }).click();
  const paintPanel = async (n) => { await page.getByRole('button', { name: new RegExp(`^Panel ${n}: `) }).click(); };
  // The first click makes colour 1; then a second colour for two more panels.
  for (const n of [1, 2, 3]) await paintPanel(n);
  await expect(page.getByRole('button', { name: 'Colour 1 · 3 panels' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '+ colour' }).click();
  for (const n of [4, 5]) await paintPanel(n);
  await expect(page.getByRole('button', { name: 'Panel 5: Colour 2' })).toBeVisible();
  // Clicking again takes the colour away.
  await paintPanel(5);
  await expect(page.getByRole('button', { name: 'Panel 5: No colour' })).toBeVisible();
  await paintPanel(5);
  // The result waits until colouring is done: leaving the Colours view.
  await expect(status(page)).toHaveText('9 panels found in grid.svg.');
  await page.getByRole('button', { name: 'cutting', exact: true }).click();
  await expect(status(page)).toHaveText('9 panels found in grid.svg. In 2 colours.');
  // All colours together first, then one at a time.
  await expect(page.locator('.sp-step-label')).toHaveText('All colours: 9 panels (1 of 4)');
  await expect(page.getByRole('button', { name: 'Previous colour' })).toBeDisabled();
  await page.getByRole('button', { name: 'Next colour' }).click();
  await expect(page.locator('.sp-step-label')).toHaveText('Colour 1: 3 panels (2 of 4)');
  await page.getByRole('button', { name: 'Next colour' }).click();
  await expect(page.locator('.sp-step-label')).toHaveText('Colour 2: 2 panels (3 of 4)');
  const wait = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download Colour 2 only' }).click();
  const one = await wait;
  expect(one.suggestedFilename()).toBe('grid-colour-2.svg');
  expect((await readFile(await one.path(), 'utf8')).match(/<path /g)).toHaveLength(2);
  await page.getByRole('button', { name: 'Next colour' }).click();
  await expect(page.locator('.sp-step-label')).toHaveText('No colour: 4 panels (4 of 4)');

  // The whole file has a group per colour, and the colours are remembered for this drawing.
  const { text } = await downloadSvg(page);
  expect(text).toContain('<g id="colour-1">');
  expect(text).toContain('<g id="colour-2">');
  await page.reload();
  await page.locator('input.sp-file').setInputFiles({ name: 'grid.svg', mimeType: 'image/svg+xml', buffer: grid });
  await expect(status(page)).toHaveText('9 panels found in grid.svg. In 2 colours.');
});

test('colouring is never interrupted: the chosen colour stays while panels are painted', async ({ page }) => {
  const mmGrid = Buffer.from(grid.toString().replace('viewBox="0 0 90 90"', 'viewBox="0 0 90 90" width="90mm" height="90mm"'));
  await page.locator('input.sp-file').setInputFiles({ name: 'grid.svg', mimeType: 'image/svg+xml', buffer: mmGrid });
  await page.getByRole('button', { name: 'sheets', exact: true }).click();
  await expect(status(page)).toHaveText(/sheet/, { timeout: 15000 });
  await page.getByRole('button', { name: 'colours', exact: true }).click();
  await page.getByRole('button', { name: /^Panel 1: / }).click();
  await page.getByRole('button', { name: '+ colour' }).click();
  for (const n of [2, 3, 4]) {
    await page.getByRole('button', { name: new RegExp(`^Panel ${n}: `) }).click();
    await page.waitForTimeout(500);
    await expect(page.getByRole('button', { name: /^Colour 2 · / })).toHaveAttribute('aria-pressed', 'true');
  }
  // Long enough for a sheet layout to have finished, had one been started.
  await page.waitForTimeout(3000);
  await expect(page.getByRole('button', { name: /^Colour 2 · / })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Panel 4: Colour 2' })).toBeFocused();
  // A download while colouring uses the latest colours.
  const { text } = await downloadSvg(page);
  expect(text).toContain('<g id="sheet-1-colour-2">');
  await expect(page.getByRole('button', { name: 'Panel 1: Colour 1' })).toBeVisible();
});

test('sheets with colours: each colour gets sheets of its own', async ({ page }) => {
  const mmGrid = Buffer.from(grid.toString().replace('viewBox="0 0 90 90"', 'viewBox="0 0 90 90" width="90mm" height="90mm"'));
  await page.locator('input.sp-file').setInputFiles({ name: 'grid.svg', mimeType: 'image/svg+xml', buffer: mmGrid });
  await expect(status(page)).toHaveText('9 panels found in grid.svg.');
  await page.getByRole('button', { name: 'colours', exact: true }).click();
  for (const n of [1, 5, 9]) await page.getByRole('button', { name: new RegExp(`^Panel ${n}: `) }).click();
  await page.getByRole('button', { name: 'sheets', exact: true }).click();
  await page.getByRole('button', { name: 'own sheets', exact: true }).click();
  await expect(status(page)).toHaveText(/^9 panels on \d sheets?\. In 1 colour\.$/, { timeout: 15000 });
  await page.getByRole('button', { name: 'cutting', exact: true }).click();
  await expect(page.locator('.sp-step-label')).toHaveText(/^All colours: 9 panels on \d sheets \(1 of 3\)$/);
  // All colours: the drawing with every panel numbered by its sheet.
  await expect(page.getByRole('img', { name: /^The drawing, each panel numbered with the sheet it is on/ })).toBeVisible();
  await page.getByRole('button', { name: 'Next colour' }).click();
  await expect(page.locator('.sp-step-label')).toHaveText('Colour 1: 3 panels on 1 sheet (2 of 3)');
  await expect(page.locator('.sp-summary li').first()).toContainText('Sheet 1: 3 panels');
  await expect(page.getByRole('img', { name: 'Where Colour 1 sits in the drawing; other colours faint' })).toBeVisible();
  const { text } = await downloadSvg(page);
  expect(text).toContain('<g id="colour-1-sheet-1">');
  expect(text).toContain('<g id="colour-0-sheet-1">');
});

test('the latest drawing comes back after a reload, until cleared', async ({ page }) => {
  await page.locator('input.sp-file').setInputFiles({ name: 'grid.svg', mimeType: 'image/svg+xml', buffer: grid });
  await expect(status(page)).toHaveText('9 panels found in grid.svg.');
  await page.reload();
  await expect(status(page)).toHaveText('9 panels found in grid.svg.');
  await page.getByRole('button', { name: 'Clear drawing' }).click();
  await expect(page.getByText('Drop an SVG file here, or open one.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Clear drawing' })).toBeHidden();
  await page.reload();
  await expect(page.getByText('Drop an SVG file here, or open one.')).toBeVisible();
  await expect(status(page)).toHaveText('');
});

test('sheets with colours together: shared sheets, each colour shown on them', async ({ page }) => {
  const mmGrid = Buffer.from(grid.toString().replace('viewBox="0 0 90 90"', 'viewBox="0 0 90 90" width="90mm" height="90mm"'));
  await page.locator('input.sp-file').setInputFiles({ name: 'grid.svg', mimeType: 'image/svg+xml', buffer: mmGrid });
  await expect(status(page)).toHaveText('9 panels found in grid.svg.');
  await page.getByRole('button', { name: 'colours', exact: true }).click();
  for (const n of [1, 5, 9]) await page.getByRole('button', { name: new RegExp(`^Panel ${n}: `) }).click();
  await page.getByRole('button', { name: 'sheets', exact: true }).click();
  await expect(page.getByRole('button', { name: 'together', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(status(page)).toHaveText('9 panels, all on 1 sheet. In 1 colour.', { timeout: 15000 });
  await page.getByRole('button', { name: 'cutting', exact: true }).click();
  await expect(page.locator('.sp-step-label')).toHaveText('All colours: 9 panels on 1 sheet (1 of 3)');
  await page.getByRole('button', { name: 'Next colour' }).click();
  await expect(page.locator('.sp-step-label')).toHaveText('Colour 1: 3 panels on 1 sheet (2 of 3)');
  await expect(page.locator('.sp-summary li').first()).toHaveText('Sheet 1: 3 panels of this colour.');
  const wait = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download Colour 1 only' }).click();
  const one = await readFile(await (await wait).path(), 'utf8');
  expect(one.match(/<path id=/g)).toHaveLength(3);
  const { text } = await downloadSvg(page);
  expect(text).toContain('<g id="sheet-1-colour-1">');
  expect(text).toContain('<g id="sheet-1-colour-0">');
});

test('files that are not drawings get a clear message', async ({ page }) => {
  const input = page.locator('input.sp-file');
  await input.setInputFiles({ name: 'notes.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('not xml <') });
  await expect(status(page)).toHaveText('notes.svg could not be read as an SVG file.');
  await expect(page.getByRole('button', { name: 'Download SVG' })).toBeDisabled();
  await input.setInputFiles({ name: 'open.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0L10 10"/></svg>') });
  await expect(status(page)).toContainText('No closed areas found in open.svg.');
});

test('one preview shows at a time', async ({ page }) => {
  await page.getByRole('button', { name: 'Try an example' }).click();
  await expect(page.getByRole('img', { name: /panels to cut/ })).toBeVisible();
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
  await page.getByRole('button', { name: 'colours', exact: true }).click();
  await page.getByRole('button', { name: /^Panel 1: / }).click();
  await expectAccessible(page, 'colours, light');
  await page.getByRole('button', { name: 'cutting', exact: true }).click();
  await expectAccessible(page, 'cutting, light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectAccessible(page, 'result, dark');
});

test('sheets: keep optimising searches on, shows progress, and stops', async ({ page }) => {
  // A 120 mm grid of 12 mm cells (100 panels), laid out on 60 mm sheets.
  const lines = Array.from({ length: 9 }, (_, i) => `M${12 * (i + 1)} -4V124M-4 ${12 * (i + 1)}H124`).join('');
  const big = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120mm" height="120mm">
<g fill="none" stroke="#000" stroke-width="1"><rect width="120" height="120"/><path d="${lines}"/></g></svg>`);
  await page.locator('input.sp-file').setInputFiles({ name: 'big.svg', mimeType: 'image/svg+xml', buffer: big });
  await expect(status(page)).toHaveText('100 panels found in big.svg.');
  const keep = page.getByRole('button', { name: 'Keep optimising' });
  await expect(keep).toBeHidden();
  await page.getByRole('button', { name: 'sheets', exact: true }).click();
  await page.getByLabel('Sheet width, millimetres').fill('60');
  await page.getByLabel('Sheet height, millimetres').fill('60');
  await expect(status(page)).toHaveText(/^100 panels on \d+ sheets\.$/, { timeout: 15000 });
  const progress = page.locator('.sp-progress');
  await expect(progress).toHaveText(/^\d+ layouts tried\. Best: \d+ sheets, the last \d+% used\.$/);
  const tried = () => progress.textContent().then((text) => Number(text.match(/^\d+/)[0]));
  const before = await tried();

  await keep.click();
  const stop = page.getByRole('button', { name: 'Stop optimising' });
  await expect(stop).toBeVisible();
  await expect(status(page)).toContainText('Looking for a better layout.');
  await expect.poll(tried, { timeout: 10000 }).toBeGreaterThan(before);
  // The download stays available while it searches.
  await expect(page.getByRole('button', { name: 'Download SVG' })).toBeEnabled();
  await stop.click();
  await expect(keep).toBeVisible();
  await expect(status(page)).toHaveText('Stopped. The best layout found is shown.');

  // Changing a setting stops it too.
  await keep.click();
  await expect(stop).toBeVisible();
  await page.getByLabel('Spacing, millimetres').fill('1');
  await expect(stop).toBeHidden();
  await expect(status(page)).toHaveText(/^100 panels on \d+ sheets\.$/, { timeout: 15000 });
  await expect(keep).toBeVisible();
  const { text } = await downloadSvg(page);
  expect(text.match(/<path /g)).toHaveLength(100);
});
