import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { encodeReceiptFrames } from '../../src/core/archive/frames';
import { archivalReceiptFixture } from '../helpers/archival-receipt';
import { cspViolations, watchViolations } from './helpers';

const bin = (name: string, bytes: Uint8Array) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });
const recover = (page: Page) => page.getByRole('button', { name: 'Recover receipt from QR images', exact: true }).click();

test('a partial set is completed by adding files, without a foreign frame ever producing a receipt', async ({ page }) => {
  const errors = await watchViolations(page);
  const original = Buffer.from(archivalReceiptFixture(100));
  const frames = await encodeReceiptFrames(original, 180);
  const foreign = await encodeReceiptFrames(archivalReceiptFixture(300), 180);
  const last = frames.length - 1;
  await page.goto('/index.html#verify');
  const panel = page.locator('.archival-recovery');
  const status = panel.locator('[role=status]');
  const link = panel.locator('a[download]');

  await page.getByLabel('Choose QR images or binary frame files')
    .setInputFiles(frames.slice(0, last).map((frame, i) => bin(`part-${i}.bin`, frame)));
  await recover(page);
  await expect(status).toContainText(`${last} of ${frames.length} QR symbols read. Missing: ${frames.length}`);
  await expect(link).toHaveCount(0);

  const more = page.getByLabel('Add more QR images or frame files');
  await more.setInputFiles([bin('other.bin', foreign[0]!), bin('last.bin', frames[last]!),
    bin('saved.pdf', Buffer.from('%PDF-1.7')), { name: 'blurry.png', mimeType: 'image/png', buffer: Buffer.from('not an image') }]);
  await recover(page);
  await expect(status).toContainText('mixes different certificates');
  await expect(link).toHaveCount(0);
  await expect(panel.locator('li', { hasText: 'saved.pdf' })).toContainText('PDF is not read directly');
  await expect(panel.locator('li', { hasText: 'blurry.png' })).toContainText('could not be read');
  await expect(panel.locator('li', { hasText: 'last.bin' })).toContainText(`QR ${frames.length} of ${frames.length}`);

  await panel.getByRole('button', { name: 'Remove other.bin', exact: true }).click();
  await recover(page);
  // Unrelated unreadable files do not discard a complete set.
  await expect(status).toContainText(`Recovered ${original.length} bytes`);
  await expect(status).toContainText('has not been verified');
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  expect(download.suggestedFilename()).toMatch(/^unaltered-recovered-[0-9a-f]{8}\.ots$/);
  expect(readFileSync((await download.path())!)).toEqual(original);

  await panel.getByRole('button', { name: 'Check this receipt in Verify', exact: true }).click();
  await expect(page.locator('#verify .inputs .picked')).toContainText(download.suggestedFilename());
  await expect(page.locator('#verify-file')).toBeFocused();
  await expect(page.locator('.verify-result')).toBeEmpty();

  await panel.getByRole('button', { name: 'Clear all images', exact: true }).click();
  await expect(panel.locator('li')).toHaveCount(0);
  await expect(link).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Recover receipt from QR images', exact: true })).toBeDisabled();
  await expect(page.getByLabel('Choose QR images or binary frame files')).toBeFocused();
  expect(await cspViolations(page)).toEqual([]);
  expect(errors.list).toEqual([]);
});

test('cancelling keeps what was read, and the list stays usable in Spanish at 360 px', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const original = Buffer.from(archivalReceiptFixture(100));
  const frames = await encodeReceiptFrames(original, 180);
  await page.goto('/index.html#settings');
  await page.getByRole('radio', { name: 'Español', exact: true }).check();
  await page.goto('/index.html#verify');
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    let held = false;
    File.prototype.arrayBuffer = function (): Promise<ArrayBuffer> {
      // Hold the second file once so Cancel arrives in the middle of a run.
      if (this.name.startsWith('frame-1-') && !held) { held = true; return new Promise<ArrayBuffer>(() => {}); }
      return read.call(this);
    };
  });
  const panel = page.locator('.archival-recovery');
  await page.getByLabel('Elegir imágenes QR o archivos de tramas binarias')
    .setInputFiles(frames.map((frame, i) => bin(`frame-${i}-${'long-name-'.repeat(8)}.bin`, frame)));
  await page.getByRole('button', { name: 'Recuperar recibo de imágenes QR', exact: true }).click();
  await expect(panel.locator('progress')).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar escaneo QR', exact: true }).click();
  await expect(panel.locator('[role=status]')).toContainText('se conservan');
  await expect(panel.locator('li').first()).toContainText('QR 1 de');
  await expect(panel.locator('li').nth(1)).toContainText('sin leer todavía');
  await expect(panel.locator('progress')).toBeHidden();
  await page.getByRole('button', { name: 'Recuperar recibo de imágenes QR', exact: true }).click();
  await expect(panel.locator('[role=status]')).toContainText(`Se recuperaron ${original.length} bytes`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});
