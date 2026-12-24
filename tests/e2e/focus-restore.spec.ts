import { sha256 } from '@noble/hashes/sha2.js';
import { expect, test, type Page } from '@playwright/test';
import { encodeReceiptFrames } from '../../src/core/archive/frames';
import { toHex } from '../../src/core/bytes';
import { serializeProof } from '../../src/core/ots/codec';
import { archivalReceiptFixture } from '../helpers/archival-receipt';
import { makeHeader } from '../helpers/chain';
import { installNetwork } from './helpers';

// WCAG 2.4.3: re-rendering a container must keep keyboard focus on the same control, never drop it to the page
// and never move it to a different control (where Enter would then do something else).
const activeTag = (page: Page): Promise<string> => page.evaluate(() => document.activeElement?.tagName ?? '');

type Held = { held: (() => void)[] };
async function holdHash(page: Page): Promise<void> {
  await page.evaluate(() => {
    const c: Held = { held: [] };
    (window as unknown as { __h: Held }).__h = c;
    const Original = window.Worker;
    window.Worker = class extends Original {
      override postMessage(message: unknown, transfer?: unknown): void {
        c.held.push(() => super.postMessage(message, transfer as Transferable[]));
      }
    } as typeof Worker;
  });
}

test('verify: choosing a file keeps focus on the file input', async ({ page }) => {
  await page.goto('/index.html#verify');
  await page.locator('#verify-file').focus();
  await page.setInputFiles('#verify-file', { name: 'mine.txt', mimeType: 'text/plain', buffer: Buffer.from('hello mine') });
  await expect(page.locator('#verify .inputs .picked')).toContainText('mine.txt');
  await expect(page.locator('#verify-file')).toBeFocused();
  expect(await activeTag(page)).toBe('INPUT');
});

test('verify: choosing a receipt keeps focus on the receipt input', async ({ page }) => {
  await page.goto('/index.html#verify');
  await page.locator('#verify-receipt').focus();
  await page.setInputFiles('#verify-receipt', { name: 'r.ots', mimeType: 'application/octet-stream', buffer: Buffer.from('junk') });
  await expect(page.locator('#verify .inputs .picked')).toContainText('r.ots');
  await expect(page.locator('#verify-receipt')).toBeFocused();
});

test('stamp: Remove keeps focus when hashing finishes, and Enter removes the file rather than copying', async ({ page }) => {
  await page.goto('/index.html#stamp');
  await holdHash(page);
  await page.setInputFiles('#stamp-file', { name: 'big.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(4096, 7) });
  await page.waitForFunction(() => (window as unknown as { __h: Held }).__h.held.length > 0);
  const remove = page.locator('.item .item-head').getByRole('button', { name: 'Remove', exact: true });
  await remove.focus();
  await page.evaluate(() => (window as unknown as { __h: Held }).__h.held.splice(0).forEach((go) => go()));
  await expect(page.locator('.item .fingerprint code.digest')).toBeVisible();
  await expect(page.locator('.item .fingerprint').getByRole('button', { name: 'Copy', exact: true })).not.toBeFocused();
  await expect(remove).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.item')).toHaveCount(0);
});

test('settings: Space on the receipt-list toggle keeps focus on it', async ({ page }) => {
  await page.goto('/index.html#settings');
  const toggle = page.getByLabel('Remember my receipts on this device');
  await toggle.focus();
  await page.keyboard.press('Space');
  await expect(toggle).toBeChecked();
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Space');
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toBeFocused();
});

test('settings: a calendar checkbox keeps focus when it is toggled', async ({ page }) => {
  await page.goto('/index.html#settings');
  const box = page.locator('#settings .advanced fieldset').first().locator('input[type=checkbox]').first();
  await box.focus();
  await page.keyboard.press('Space');
  await expect(box).not.toBeChecked();
  await expect(box).toBeFocused();
  await page.keyboard.press('Space');
  await expect(box).toBeChecked();
  await expect(box).toBeFocused();
});

test('settings: the minimum-calendars field keeps focus when stepped with the keyboard', async ({ page }) => {
  await page.goto('/index.html#settings');
  const min = page.locator('#min-cal');
  const before = await min.inputValue();
  await min.focus();
  await page.keyboard.press(before === '1' ? 'ArrowUp' : 'ArrowDown');
  await expect(min).not.toHaveValue(before);
  await expect(min).toBeFocused();
});

test('settings: removing a stored receipt never moves focus onto the next receipt', async ({ page }) => {
  await page.goto('/index.html#stamp');
  await page.evaluate(() => {
    localStorage.setItem('unaltered.receipts.enabled', '1');
    const rows = [1, 2, 3].map((n) => ({ digestHex: String(n).repeat(64), createdAtUtc: `2026-01-0${n}T00:00:00Z`, label: `r${n}` }));
    localStorage.setItem('unaltered.receipts.v1', JSON.stringify(rows));
  });
  await page.goto('/index.html#settings');
  const removes = page.locator('.receipt-list').getByRole('button', { name: 'Remove', exact: true });
  await expect(removes).toHaveCount(3);
  await removes.first().focus();
  await page.keyboard.press('Enter');
  await expect(removes).toHaveCount(2);
  // A held Enter repeats keydown; it must not reach another receipt's Remove button.
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(removes).toHaveCount(2);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('unaltered.receipts.v1') ?? '[]').length)).toBe(2);
  await expect(page.locator('#settings .receipts h3')).toBeFocused();
});

// A pressed button is rebuilt as disabled while it works, which drops focus to the page. Focus waits at the result
// instead, and never on Cancel: a held Enter would then run and cancel in turn.
const CONTENT = Buffer.from('focus fixture');
const PENDING = Buffer.from(serializeProof({
  digest: sha256(CONTENT),
  root: { msg: sha256(CONTENT), children: [], attestations: [{ kind: 'pending', uri: 'https://alice.btc.calendar.opentimestamps.org' }] },
}));
const upload = (name: string, buffer: Uint8Array = CONTENT): { name: string; mimeType: string; buffer: Buffer } =>
  ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(buffer) });

type Reads = { __reads: (() => void)[] };
/** Holds every read of a receipt or frame file, so that one entry is one started run. */
async function holdReads(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as Reads;
    w.__reads = [];
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function (): Promise<ArrayBuffer> {
      if (/\.(ots|bin)$/.test(this.name)) await new Promise<void>((resolve) => w.__reads.push(resolve));
      return read.call(this);
    };
  });
}
const runs = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as Reads).__reads.length);
const release = (page: Page): Promise<void> => page.evaluate(() => (window as unknown as Reads).__reads.forEach((go) => go()));
/** keyboard.down on a key that is already down repeats it, as a held key does. */
async function hold(page: Page, key: string, times = 4): Promise<void> {
  for (let i = 0; i < times; i++) await page.keyboard.down(key);
}
const holdEnter = (page: Page, times?: number): Promise<void> => hold(page, 'Enter', times);

interface Panel {
  name: string;
  select(page: Page): Promise<void>;
  /** the start button */
  start: string;
  cancel: string;
  /** holds focus while the run is active */
  busy: string;
  /** holds focus once there is an answer */
  answer: string;
}
const PANELS: Panel[] = [
  { name: 'verify', start: '#verify-run', cancel: '#verify-cancel', busy: '.verify-result', answer: '.verify-result h3',
    select: async (page) => {
      await page.setInputFiles('#verify-file', upload('a.txt'));
      await page.setInputFiles('#verify-receipt', upload('a.txt.ots', PENDING));
    } },
  { name: 'batch', start: '#batch-run', cancel: '#batch-cancel', busy: '.batch-results', answer: '.batch-summary',
    select: async (page) => {
      await page.setInputFiles('#batch-files', upload('a.txt'));
      await page.setInputFiles('#batch-receipts', upload('a.txt.ots', PENDING));
    } },
  { name: 'upgrade', start: '#upgrade-run', cancel: '#upgrade-cancel', busy: '.upgrade-result', answer: '.upgrade-result .notice',
    select: async (page) => { await page.setInputFiles('#upgrade-receipt', upload('a.txt.ots', PENDING)); } },
  { name: 'batch upgrade', start: '#upgrade-run', cancel: '#upgrade-cancel', busy: '.upgrade-result', answer: '.upgrade-progress',
    select: async (page) => { await page.setInputFiles('#upgrade-receipt', [upload('a.txt.ots', PENDING), upload('b.txt.ots', PENDING)]); } },
  { name: 'offline check', start: '#offline-run', cancel: '#offline-cancel', busy: '.offline-result', answer: '.offline-result h3',
    select: async (page) => {
      await page.locator('.offline-check > summary').click();
      await page.setInputFiles('#offline-file', upload('a.txt'));
      await page.setInputFiles('#offline-receipt', upload('a.txt.ots', PENDING));
      await page.locator('#offline-source-manual').check();
      await page.locator('#offline-height').fill('1');
      // An unusable header ends the check before the receipt is read, so give one that passes.
      const header = makeHeader(sha256(CONTENT));
      await page.locator('#offline-hash').fill(header.hashHex);
      await page.locator('#offline-header').fill(toHex(header.raw));
    } },
];

for (const panel of PANELS) {
  test(`${panel.name}: a held Enter starts one run, and focus waits at the result`, async ({ page, context }) => {
    await installNetwork(context, { pendingCors: true });
    await page.goto('/index.html#verify');
    await holdReads(page);
    await panel.select(page);
    await page.locator(panel.start).focus();
    await holdEnter(page);
    await expect.poll(() => runs(page)).toBe(1);
    await expect(page.locator(panel.busy)).toBeFocused();
    await expect(page.locator(panel.cancel)).toBeVisible();
    await release(page);
    // A batch reads one receipt at a time.
    if (panel.name === 'batch upgrade') { await expect.poll(() => runs(page)).toBe(2); await release(page); }
    await expect(page.locator(panel.answer).first()).toBeFocused();
    await expect(page.locator(panel.answer).first()).toBeInViewport();
    await holdEnter(page);
    await page.keyboard.up('Enter');
    expect(await runs(page)).toBe(panel.name === 'batch upgrade' ? 2 : 1);
  });

  test(`${panel.name}: a held Tab moves past the start button`, async ({ page }) => {
    await page.goto('/index.html#verify');
    await panel.select(page);
    await page.locator(panel.start).focus();
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator(panel.start)).not.toBeFocused();
    // The first Tab reaches the start button; the repeats have to leave it.
    await hold(page, 'Tab', 2);
    await page.keyboard.up('Tab');
    await expect(page.locator(panel.start)).not.toBeFocused();
  });

  test(`${panel.name}: a run started without focus still catches a user whose Cancel goes away`, async ({ page, context }) => {
    await installNetwork(context, { pendingCors: true });
    await page.goto('/index.html#verify');
    await holdReads(page);
    await panel.select(page);
    // As assistive technology does, and Safari for a mouse click.
    await page.locator(panel.start).evaluate((button: HTMLElement) => button.click());
    await expect.poll(() => runs(page)).toBe(1);
    await page.locator(panel.cancel).focus();
    await release(page);
    if (panel.name === 'batch upgrade') { await expect.poll(() => runs(page)).toBe(2); await release(page); }
    await expect(page.locator(panel.answer).first()).toBeFocused();
  });

  test(`${panel.name}: a mouse user who scrolled away is not pulled back`, async ({ page, context }) => {
    await page.setViewportSize({ width: 800, height: 300 });
    await installNetwork(context, { pendingCors: true });
    await page.goto('/index.html#verify');
    await holdReads(page);
    await panel.select(page);
    await page.locator(panel.start).click();
    await expect.poll(() => runs(page)).toBe(1);
    await page.mouse.wheel(0, -20_000);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await release(page);
    if (panel.name === 'batch upgrade') { await expect.poll(() => runs(page)).toBe(2); await release(page); }
    await expect(page.locator(panel.answer).first()).toBeFocused();
    await expect(page.locator(panel.answer).first()).not.toBeInViewport();
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });

  test(`${panel.name}: a held Enter on Cancel cancels once and returns to the start button`, async ({ page, context }) => {
    await installNetwork(context, { pendingCors: true });
    await page.goto('/index.html#verify');
    await holdReads(page);
    await panel.select(page);
    await page.locator(panel.start).focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => runs(page)).toBe(1);
    await page.locator(panel.cancel).focus();
    await holdEnter(page);
    await page.keyboard.up('Enter');
    await expect(page.locator(panel.start)).toBeFocused();
    await expect(page.locator(panel.cancel)).toHaveCount(0);
    expect(await runs(page)).toBe(1);
  });

  test(`${panel.name}: a user who moved elsewhere is left alone`, async ({ page, context }) => {
    await installNetwork(context, { pendingCors: true });
    await page.goto('/index.html#verify');
    await holdReads(page);
    await panel.select(page);
    await page.locator(panel.start).focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => runs(page)).toBe(1);
    await page.locator('#nav-verify').focus();
    await release(page);
    if (panel.name === 'batch upgrade') { await expect.poll(() => runs(page)).toBe(2); await release(page); }
    await expect(page.locator(panel.cancel)).toHaveCount(0);
    await expect(page.locator('#nav-verify')).toBeFocused();
  });
}

test('batch upgrade: a user on the download of a finished receipt stays there when the run ends', async ({ page, context }) => {
  await installNetwork(context, { confirm: true });
  await page.goto('/index.html#verify');
  await holdReads(page);
  await page.setInputFiles('#upgrade-receipt', [upload('a.txt.ots', PENDING), upload('b.txt.ots', PENDING)]);
  await page.locator('#upgrade-run').focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => runs(page)).toBe(1);
  await release(page);
  await expect.poll(() => runs(page)).toBe(2);
  const link = page.locator('.upgrade-items a[download]').first();
  await link.focus();
  await release(page);
  await expect(page.locator('.upgrade-progress')).toHaveText('Finished: 2 of 2 receipts checked.');
  await expect(page.locator('#upgrade-cancel')).toHaveCount(0);
  await expect(link).toBeFocused();
  const download = page.waitForEvent('download');
  await page.keyboard.press('Enter');
  expect((await download).suggestedFilename()).toBe('a.txt.upgraded.ots');
});

test('batch: a user reading the trust notice stays there when the run ends', async ({ page, context }) => {
  const chain = await installNetwork(context);
  chain.roots.set(840_000, sha256(CONTENT));
  const confirmed = serializeProof({ digest: sha256(CONTENT), root: { msg: sha256(CONTENT), children: [], attestations: [{ kind: 'bitcoin', height: 840_000 }] } });
  await page.goto('/index.html#verify');
  await holdReads(page);
  await page.setInputFiles('#batch-files', [upload('a.txt'), upload('b.txt')]);
  await page.setInputFiles('#batch-receipts', [upload('a.txt.ots', confirmed), upload('b.txt.ots', confirmed)]);
  await page.locator('#batch-run').focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => runs(page)).toBe(1);
  await release(page);
  await expect.poll(() => runs(page)).toBe(2);
  const node = page.locator('.batch-results details.l2 summary');
  await node.focus();
  await release(page);
  await expect(page.locator('.batch-summary')).toBeVisible();
  await expect(page.locator('#batch-cancel')).toHaveCount(0);
  await expect(node).toBeFocused();
});

test('verify: after an error, focus returns to Check', async ({ page }) => {
  await page.goto('/index.html#verify');
  await page.setInputFiles('#verify-file', upload('a.txt'));
  await page.setInputFiles('#verify-receipt', upload('a.txt.ots', Buffer.alloc(1024 * 1024 + 1)));
  await page.locator('#verify-run').focus();
  await holdEnter(page);
  await page.keyboard.up('Enter');
  await expect(page.locator('.verify-result [role=alert]')).toBeVisible();
  await expect(page.locator('#verify-run')).toBeFocused();
});

test('verify: an evidence ZIP export returns focus to its button and runs once for a held Enter', async ({ page }) => {
  await page.goto('/index.html#verify');
  await holdReads(page);
  await page.setInputFiles('#verify-file', upload('a.txt'));
  await page.setInputFiles('#verify-receipt', upload('a.txt.ots', PENDING));
  await page.locator('#verify-zip').focus();
  await holdEnter(page);
  await expect.poll(() => runs(page)).toBe(1);
  await expect(page.locator('.export-result')).toBeFocused();
  const download = page.waitForEvent('download');
  await release(page);
  await download;
  await expect(page.locator('#verify-zip')).toBeFocused();
  await holdEnter(page);
  await page.keyboard.up('Enter');
  expect(await runs(page)).toBe(1);
});

test('QR recovery: a held Enter recovers once, and focus waits at the status', async ({ page }) => {
  const frames = await encodeReceiptFrames(archivalReceiptFixture(100), 180);
  await page.goto('/index.html#verify');
  await holdReads(page);
  await page.getByLabel('Choose QR images or binary frame files')
    .setInputFiles(frames.map((frame, i) => upload(`part-${i}.bin`, frame)));
  const panel = page.locator('.archival-recovery');
  const start = panel.getByRole('button', { name: 'Recover receipt from QR images', exact: true });
  await start.focus();
  await holdEnter(page);
  await expect(panel.locator('[role=status]')).toBeFocused();
  for (let i = 1; i <= frames.length; i++) {
    await expect.poll(() => runs(page)).toBe(i);
    await release(page);
  }
  await expect(panel.locator('a[download]')).toHaveCount(1);
  await expect(panel.locator('[role=status]')).toBeFocused();
  await holdEnter(page);
  await page.keyboard.up('Enter');
  expect(await runs(page)).toBe(frames.length);
  // The next Tab reaches the recovered receipt.
  await page.keyboard.press('Tab');
  await expect(panel.locator('a[download]')).toBeFocused();
});

test('QR recovery: after a cancel or a failure, focus returns to Recover', async ({ page }) => {
  await page.goto('/index.html#verify');
  await holdReads(page);
  await page.getByLabel('Choose QR images or binary frame files').setInputFiles([upload('noise.bin', Buffer.alloc(100))]);
  const panel = page.locator('.archival-recovery');
  const start = panel.getByRole('button', { name: 'Recover receipt from QR images', exact: true });
  const cancel = panel.getByRole('button', { name: 'Cancel QR scan', exact: true });
  await start.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => runs(page)).toBe(1);
  await cancel.focus();
  await holdEnter(page);
  await page.keyboard.up('Enter');
  await expect(start).toBeFocused();
  expect(await runs(page)).toBe(1);

  await page.keyboard.press('Enter');
  await expect.poll(() => runs(page)).toBe(2);
  await release(page);
  await expect(panel.locator('li')).toContainText('could not be read');
  await expect(start).toBeFocused();
});

test('QR recovery: a run started without focus still catches a user whose Cancel is disabled', async ({ page }) => {
  await page.goto('/index.html#verify');
  await holdReads(page);
  await page.getByLabel('Choose QR images or binary frame files').setInputFiles([upload('noise.bin', Buffer.alloc(100))]);
  const panel = page.locator('.archival-recovery');
  const start = panel.getByRole('button', { name: 'Recover receipt from QR images', exact: true });
  await start.evaluate((button: HTMLElement) => button.click());
  await expect.poll(() => runs(page)).toBe(1);
  await panel.getByRole('button', { name: 'Cancel QR scan', exact: true }).focus();
  await release(page);
  await expect(panel.locator('li')).toContainText('could not be read');
  await expect(start).toBeFocused();
});
