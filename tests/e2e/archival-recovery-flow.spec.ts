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
  // The panel status is itself live; repeating it in the global region would speak it twice.
  await page.waitForTimeout(200);
  await expect(page.locator('[aria-live], [role=status]').filter({ hasText: 'is now the receipt' })).toHaveCount(1);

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

test('a refused or already listed addition keeps the recovered receipt', async ({ page }) => {
  const frames = await encodeReceiptFrames(archivalReceiptFixture(100), 180);
  const chosen = frames.map((frame, i) => bin(`part-${i}.bin`, frame));
  await page.goto('/index.html#verify');
  const panel = page.locator('.archival-recovery');
  const status = panel.locator('[role=status]');
  const link = panel.locator('a[download]');
  // Fixed modification times make the second selection a true duplicate of the first.
  const addAgain = (): Promise<void> => panel.locator('#archive-more').evaluate((input: HTMLInputElement) => {
    const transfer = new DataTransfer();
    for (const file of (window as unknown as { kept: File[] }).kept) transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change'));
  });
  await page.getByLabel('Choose QR images or binary frame files').evaluate((input: HTMLInputElement, parts) => {
    const files = parts.map(p => new File([new Uint8Array(p.bytes)], p.name, { lastModified: 1 }));
    (window as unknown as { kept: File[] }).kept = files;
    const transfer = new DataTransfer();
    for (const file of files) transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change'));
  }, chosen.map(c => ({ name: c.name, bytes: [...c.buffer] })));
  await recover(page);
  await expect(link).toHaveCount(1);

  await addAgain();
  await expect(status).toContainText('already in the list');
  await expect(link).toHaveCount(1);

  await page.getByLabel('Add more QR images or frame files')
    .setInputFiles(Array.from({ length: 65 }, (_, i) => bin(`extra-${i}.bin`, frames[0]!)));
  await expect(status).toContainText('Choose up to 64');
  await expect(panel.locator('li')).toHaveCount(frames.length);
  await expect(link).toHaveCount(1);
});

test('a refused addition does not cancel a running scan', async ({ page }) => {
  const frames = await encodeReceiptFrames(archivalReceiptFixture(100), 180);
  await page.goto('/index.html#verify');
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function (): Promise<ArrayBuffer> {
      if (!/^part-[01]/.test(this.name)) return read.call(this);
      return new Promise<ArrayBuffer>(resolve => {
        (window as unknown as { held: string }).held = this.name;
        (window as unknown as { release: () => void }).release = () => { void read.call(this).then(resolve); };
      });
    };
  });
  const reading = (name: string): Promise<void> => expect.poll(() => page.evaluate(() => (window as unknown as { held?: string }).held)).toBe(name);
  const release = (): Promise<void> => page.evaluate(() => { (window as unknown as { release: () => void }).release(); });
  const panel = page.locator('.archival-recovery');
  await page.getByLabel('Choose QR images or binary frame files')
    .setInputFiles(frames.map((frame, i) => bin(`part-${i}.bin`, frame)));
  await recover(page);
  await reading('part-0.bin');
  await page.getByLabel('Add more QR images or frame files')
    .setInputFiles(Array.from({ length: 65 }, (_, i) => bin(`extra-${i}.bin`, frames[0]!)));
  await expect(panel.locator('[role=status]')).toContainText('Choose up to 64');
  await expect(panel.locator('progress')).toBeVisible();
  // The next file must not wipe out the reason before anyone can read it.
  await release();
  await reading('part-1.bin');
  await expect(panel.locator('[role=status]')).toContainText('Choose up to 64');
  await release();
  await expect(panel.locator('a[download]')).toHaveCount(1);
  await expect(panel.locator('[role=status]')).not.toContainText('Choose up to 64');
});

test('two printings and conflicting copies are named, and yield no receipt', async ({ page }) => {
  const receipt = archivalReceiptFixture(100);
  const coarse = await encodeReceiptFrames(receipt, 180);
  const fine = await encodeReceiptFrames(receipt, 140);
  expect(fine.length).not.toBe(coarse.length);
  await page.goto('/index.html#verify');
  const panel = page.locator('.archival-recovery');
  const status = panel.locator('[role=status]');
  await page.getByLabel('Choose QR images or binary frame files')
    .setInputFiles([...coarse.map((f, i) => bin(`coarse-${i}.bin`, f)), bin('fine-0.bin', fine[0]!)]);
  await recover(page);
  await expect(status).toContainText('two printings');
  await expect(status).toContainText(`${coarse.length} QR: coarse-0.bin`);
  await expect(status).toContainText(`${fine.length} QR: fine-0.bin`);
  await expect(panel.locator('a[download]')).toHaveCount(0);

  const damaged = coarse[1]!.slice(); damaged[90]! ^= 1;
  await panel.getByRole('button', { name: 'Remove fine-0.bin', exact: true }).click();
  await page.getByLabel('Add more QR images or frame files').setInputFiles([bin('damaged.bin', damaged)]);
  await recover(page);
  await expect(status).toContainText('two different contents');
  await expect(status).toContainText('coarse-1.bin, damaged.bin');
  await expect(status).not.toContainText('coarse-0.bin');
  await expect(panel.locator('a[download]')).toHaveCount(0);
});

test('files dropped anywhere on the panel are added, not opened by the browser', async ({ page }) => {
  const frames = await encodeReceiptFrames(archivalReceiptFixture(100), 180);
  await page.goto('/index.html#verify');
  const panel = page.locator('.archival-recovery');
  await page.getByLabel('Choose QR images or binary frame files').setInputFiles([bin('part-0.bin', frames[0]!)]);
  const drop = (selector: string, name: string, bytes: Uint8Array): Promise<boolean[]> =>
    panel.locator(selector).first().evaluate((node, file) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(file.bytes)], file.name));
      return ['dragover', 'drop'].map(type =>
        !node.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true })));
    }, { name, bytes: [...bytes] });
  expect(await drop('[role=status]', 'onto-status.bin', frames[1]!)).toEqual([true, true]);
  await expect(panel.locator('li')).toHaveCount(2);
  expect(await drop('.archival-files', 'onto-list.bin', frames[2]!)).toEqual([true, true]);
  await expect(panel.locator('li')).toHaveCount(3);
  // The drop box handles its own drop; the panel must not add the same file twice.
  await drop('.drop-wrap:not([hidden])', 'onto-box.bin', frames[0]!);
  await expect(panel.locator('li')).toHaveCount(4);
});
