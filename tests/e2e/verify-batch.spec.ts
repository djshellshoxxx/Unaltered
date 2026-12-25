import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { fromHex } from '../../src/core/bytes';
import { serializeProof } from '../../src/core/ots/codec';
import { TABLES } from '../../src/ui/strings';
import { cspViolations, installNetwork, sha256hex, watchViolations } from './helpers';

const CONTENT = Buffer.from('batch fixture');
const DIGEST = fromHex(sha256hex(CONTENT));
const proof = (attestation: { kind: 'pending'; uri: string } | { kind: 'bitcoin'; height: number }): Buffer =>
  Buffer.from(serializeProof({ digest: DIGEST, root: { msg: DIGEST, children: [], attestations: [attestation] } }));
const file = (name: string, buffer: Buffer = CONTENT): { name: string; mimeType: string; buffer: Buffer } => ({
  name, mimeType: 'application/octet-stream', buffer,
});

test('one mixed selection verifies, summarises and exports the batch without CSP violations', async ({ page, context }) => {
  const chain = await installNetwork(context);
  chain.roots.set(840_000, DIGEST);
  const violations = await watchViolations(page);
  await page.goto('/index.html#verify');
  await page.setInputFiles('#batch-files', [
    file('anchored.txt'),
    file('waiting.txt'),
    file('other.txt', Buffer.from('another file')),
    file('anchored.txt.upgraded.ots', proof({ kind: 'bitcoin', height: 840_000 })),
    file('waiting.txt.ots', proof({ kind: 'pending', uri: 'https://calendar.example' })),
    file('other.txt.ots', proof({ kind: 'pending', uri: 'https://calendar.example' })),
  ]);
  await page.getByRole('button', { name: TABLES.en['batch.run'], exact: true }).click();
  const output = page.locator('.batch-results');
  await expect(output.locator('.batch-summary')).toHaveText('1 verified, 1 pending, 1 not verified');
  await expect(output).toContainText(TABLES.en['copy.pendingNotProof']);
  await expect(output).toContainText(TABLES.en['verify.trust.title']);
  await expect(output.locator('li.result-VERIFIED')).toContainText(TABLES.en['verify.state.VERIFIED']);
  await expect(output.locator('li.result-NO_MATCH_FILE')).toContainText(TABLES.en['verify.state.NO_MATCH_FILE']);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    output.getByRole('link', { name: TABLES.en['batch.download'] }).click(),
  ]);
  const report = JSON.parse(readFileSync((await download.path())!, 'utf8')) as { format: string; summary: unknown; items: { status: string }[] };
  expect(report.format).toBe('UNALTERED-BATCH-VERIFICATION/1');
  expect(report.summary).toEqual({ verified: 1, pending: 1, notVerified: 1 });
  expect(report.items.map((item) => item.status)).toEqual(['VERIFIED', 'PENDING', 'NO_MATCH_FILE']);
  expect(violations.list).toEqual([]);
  expect(await cspViolations(page)).toEqual([]);
});

test('a single check shows a labelled hashing bar and finishes', async ({ page }) => {
  await page.goto('/index.html#verify');
  // Record the states the result area passes through: a small file hashes too fast to sample.
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __seen: string[] }).__seen = seen;
    const area = document.querySelector('.verify-result')!;
    new MutationObserver(() => {
      const bar = area.querySelector('progress');
      seen.push(bar ? `bar:${bar.closest('label')!.textContent}` : area.textContent!);
    }).observe(area, { childList: true });
  });
  await page.setInputFiles('#verify-file', file('big.bin', Buffer.alloc(9 * 1024 * 1024)));
  await page.setInputFiles('#verify-receipt', file('big.bin.ots', proof({ kind: 'pending', uri: 'https://calendar.example' })));
  await page.getByRole('button', { name: TABLES.en['verify.check'], exact: true }).click();
  await expect(page.locator('.verify-result')).toContainText(TABLES.en['verify.state.NO_MATCH_FILE']);
  const seen = await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen);
  expect(seen).toContain(`bar:${TABLES.en['verify.hashing']}`);
  expect(seen).toContain(TABLES.en['verify.sources']);
});

test('long file names do not widen a phone screen', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/index.html#verify');
  const long = 'n'.repeat(100);
  const width = (): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth);
  await page.setInputFiles('#batch-files', [file(`${long}.txt`)]);
  await page.setInputFiles('#batch-receipts', [file(`${long}x.ots`)]);
  const run = page.getByRole('button', { name: TABLES.en['batch.run'], exact: true });
  await run.click();
  await expect(page.locator('.batch-results [role=alert]')).toContainText(long);
  expect(await width()).toBeLessThanOrEqual(360);
  await page.setInputFiles('#batch-receipts', [file(`${long}.txt.ots`, proof({ kind: 'pending', uri: 'https://calendar.example' }))]);
  await run.click();
  await expect(page.locator('.batch-summary')).toBeVisible();
  expect(await width()).toBeLessThanOrEqual(360);
});
