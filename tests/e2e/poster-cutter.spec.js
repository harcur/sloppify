// SPDX-FileCopyrightText: 2026 sloppify contributors
// SPDX-License-Identifier: MIT

import { test, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import { trackExternalRequests, markNoticeSeen, expectAccessible } from './helpers.js';
import { PDFDocument, degrees, rgb } from '../../tools/poster-cutter/vendor/pdf-lib/pdf-lib.esm.min.js';

// A4 and centimetres; US locales start with Letter and inches.
test.use({ locale: 'en-GB' });

let external;
let errors;
test.beforeEach(async ({ page, baseURL }) => {
  external = trackExternalRequests(page, baseURL);
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) errors.push(m.text()); });
  await markNoticeSeen(page);
});
test.afterEach(() => {
  expect(external, 'requests outside the site').toEqual([]);
  expect(errors, 'page errors').toEqual([]);
});

const summary = (page) => page.locator('.pc-summary');
const pdfInput = (page) => page.locator('main input[type="file"]');
const asFile = (buffer, name = 'plan.pdf') => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(buffer) });

async function openSample(page) {
  await page.goto('./tools/poster-cutter/');
  await page.getByRole('button', { name: 'Try a sample' }).click();
  await expect(summary(page)).toContainText('2 × 2 sheets');
}

async function downloadPoster(page, testInfo) {
  const waiting = page.waitForEvent('download');
  await page.getByRole('button', { name: /^Download/ }).click();
  const download = await waiting;
  const path = testInfo.outputPath(download.suggestedFilename());
  await download.saveAs(path);
  return { name: download.suggestedFilename(), doc: await PDFDocument.load(await fs.readFile(path)) };
}

test('sample: change the size, leave a sheet out, download', async ({ page }, testInfo) => {
  await openSample(page);
  await page.getByRole('button', { name: 'More sheets wide' }).click();
  await expect(summary(page)).toContainText('3 × 3 sheets');
  await page.getByRole('button', { name: 'Sheet A1' }).click();
  await expect(page.getByRole('button', { name: 'Sheet A1' })).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: 'Download 8 sheets' })).toBeVisible();
  const { name, doc } = await downloadPoster(page, testInfo);
  expect(name).toBe('sample-poster.pdf');
  expect(doc.getPageCount()).toBe(8);
});

test('typing a width, and going back to actual size', async ({ page }) => {
  await openSample(page);
  await page.getByLabel('Width (cm)').fill('50');
  await expect(summary(page)).toContainText('50.0 × 70.7 cm');
  await expect(page.getByLabel('Scale (%)')).toHaveValue('238.1');
  await page.getByRole('button', { name: 'Use actual size (100%)' }).click();
  await expect(summary(page)).toContainText('21.0 × 29.7 cm');
});

test('the size slider is not trapped by snapping when used with the keyboard', async ({ page }) => {
  await openSample(page);
  const slider = page.getByLabel('Poster size');
  await slider.focus();
  const before = Number(await slider.inputValue());
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  expect(Number(await slider.inputValue())).toBe(before + 5);
});

test('arrow keys move between sheets', async ({ page }) => {
  await openSample(page);
  await page.getByRole('button', { name: 'Sheet A1' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('button', { name: 'Sheet B2' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Download 3 sheets' })).toBeVisible();
});

test('dragging moves the poster on the paper without leaving a sheet out', async ({ page }) => {
  await openSample(page);
  const middle = page.getByRole('button', { name: 'Middle', exact: true });
  await expect(middle).toHaveAttribute('aria-pressed', 'true');
  const box = await page.locator('.pc-stage').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 30);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 60, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByRole('button', { name: 'Bottom', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Download 4 sheets' })).toBeVisible();
});

test('a turned, cropped page and page switching', async ({ page }, testInfo) => {
  const doc = await PDFDocument.create();
  doc.addPage([300, 300]).drawRectangle({ x: 10, y: 10, width: 50, height: 50, color: rgb(1, 0, 0) });
  const turned = doc.addPage([700, 900]);
  turned.drawRectangle({ x: 100, y: 100, width: 100, height: 60, color: rgb(0, 0, 1) });
  turned.setCropBox(100, 100, 400, 600);
  turned.setRotation(degrees(90));
  await page.goto('./tools/poster-cutter/');
  await pdfInput(page).setInputFiles(asFile(await doc.save()));
  await expect(page.getByText('Page 1 of 2')).toBeVisible();
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(page.getByText('Page 2 of 2')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Landscape' })).toHaveAttribute('aria-pressed', 'true');
  const { name, doc: out } = await downloadPoster(page, testInfo);
  expect(name).toBe('plan-poster.pdf');
  expect(out.getPage(0).getWidth()).toBeGreaterThan(out.getPage(0).getHeight());
});

test('a file that is not a PDF shows an error', async ({ page }) => {
  await page.goto('./tools/poster-cutter/');
  await pdfInput(page).setInputFiles(asFile('hello', 'notes.pdf'));
  await expect(page.getByText('This file could not be read')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose a PDF' })).toBeVisible();
});

test('paper settings are remembered', async ({ page }) => {
  await openSample(page);
  await page.getByLabel('Paper size').selectOption('a3');
  await page.reload();
  await page.getByRole('button', { name: 'Try a sample' }).click();
  await expect(page.getByLabel('Paper size')).toHaveValue('a3');
});

test('the libraries load only when a file is opened', async ({ page }) => {
  const vendor = [];
  page.on('request', (r) => { if (r.url().includes('/vendor/')) vendor.push(r.url()); });
  await page.goto('./tools/poster-cutter/');
  await expect(page.getByRole('button', { name: 'Choose a PDF' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(vendor).toEqual([]);
});

for (const scheme of ['light', 'dark']) {
  test(`accessibility (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.goto('./tools/poster-cutter/');
    await expectAccessible(page, 'start');
    await openSample(page);
    await page.getByRole('button', { name: 'Sheet A1' }).click();
    await expectAccessible(page, 'poster view');
    await page.getByRole('button', { name: 'Sheets', exact: true }).click();
    await expectAccessible(page, 'sheets view');
  });
}
