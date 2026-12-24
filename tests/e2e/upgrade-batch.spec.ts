// Upgrading a stamp batch, and the offline header check, in a real browser under the app's CSP. Mocked routes only.
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { sha256 } from '@noble/hashes/sha2.js';
import { toHex } from '../../src/core/bytes';
import { stampBatch } from '../../src/core/ots/calendar';
import { serializeProof, serializeTree } from '../../src/core/ots/codec';
import { makeHeader } from '../helpers/chain';
import { bytesOf, cspViolations, installNetwork, watchViolations } from './helpers';

const CALENDAR = 'https://alice.btc.calendar.opentimestamps.org';

test('a batch with one damaged receipt upgrades the rest with one lookup and downloads one ZIP', async ({ page, context }) => {
  const chain = await installNetwork(context, { confirm: true });
  const { proofs } = await stampBatch([1, 2].map((n) => sha256(Uint8Array.of(n))), {
    calendars: [CALENDAR], minAccepted: 1,
    net: { fetchImpl: async (_url, init) => new Response(serializeTree({ msg: init!.body as Uint8Array, children: [], attestations: [{ kind: 'pending', uri: CALENDAR }] }) as BodyInit) },
  });
  const errors = await watchViolations(page);
  await page.goto('/index.html#verify');
  const file = (name: string, buffer: Uint8Array) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(buffer) });
  await page.setInputFiles('#upgrade-receipt', [file('a.txt.ots', proofs[0]!), file('bad.ots', bytesOf('invalid')), file('b.txt.ots', proofs[1]!)]);
  await page.getByRole('button', { name: 'Check for confirmation', exact: true }).click();
  await expect(page.locator('.upgrade-progress')).toHaveText('Finished: 3 of 3 receipts checked.');
  await expect(page.locator('.upgrade-items li span')).toHaveText(['Bitcoin data added', 'Invalid receipt', 'Bitcoin data added']);
  expect(chain.timestampGets).toHaveLength(1);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Download all upgraded receipts (ZIP, 2 files)' }).click()]);
  const zip = readFileSync((await download.path())!).toString('latin1');
  expect(zip).toContain('a.txt.upgraded.ots');
  expect(zip).toContain('b.txt.upgraded.ots');
  await expect(page.locator('.result-VERIFIED')).toHaveCount(0);
  expect(errors.list).toEqual([]);
  expect(await cspViolations(page)).toEqual([]);
});

test('the offline header check matches without any request leaving the page', async ({ page, context }) => {
  const original = bytesOf('offline e2e file');
  const digest = sha256(original);
  const header = makeHeader(digest);
  const receipt = serializeProof({ digest, root: { msg: digest, children: [], attestations: [{ kind: 'bitcoin', height: 42 }] } });
  const errors = await watchViolations(page);
  await page.goto('/index.html#verify');
  await page.locator('.offline-check summary').click();
  const requests: string[] = [];
  context.on('request', (request) => requests.push(request.url()));
  await page.setInputFiles('#offline-file', { name: 'a.txt', mimeType: 'text/plain', buffer: original });
  await page.setInputFiles('#offline-receipt', { name: 'a.txt.ots', mimeType: 'application/octet-stream', buffer: Buffer.from(receipt) });
  await page.getByRole('radio', { name: 'Type the header values' }).check();
  await page.getByLabel('Block height').fill('42');
  await page.getByLabel('Block hash (64 hex characters)').fill(header.hashHex);
  await page.getByLabel('Block header (160 hex characters)').fill(toHex(header.raw));
  await page.getByRole('button', { name: 'Check against this header' }).click();
  const card = page.locator('.offline-card');
  await expect(card.getByRole('heading')).toHaveText('Matches the header you supplied');
  await expect(card).toContainText('Bitcoin consensus was not checked');
  await expect(card).not.toContainText('✔');
  await expect(page.locator('.result-VERIFIED')).toHaveCount(0);
  // Only the app's own static files (the hash worker) may be loaded; nothing reaches a calendar, explorer or other host.
  const origin = new URL(page.url()).origin;
  expect(requests.filter((url) => !url.startsWith(`${origin}/`) && !url.startsWith('blob:'))).toEqual([]);
  expect(errors.list).toEqual([]);
  expect(await cspViolations(page)).toEqual([]);
});

test('long receipt names wrap on a narrow screen', async ({ page, context }) => {
  await installNetwork(context, { confirm: true });
  const { proofs } = await stampBatch([3, 4].map((n) => sha256(Uint8Array.of(n))), {
    calendars: [CALENDAR], minAccepted: 1,
    net: { fetchImpl: async (_url, init) => new Response(serializeTree({ msg: init!.body as Uint8Array, children: [], attestations: [{ kind: 'pending', uri: CALENDAR }] }) as BodyInit) },
  });
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/index.html#verify');
  const long = 'Screenshot_20261224-104512_Banking_Application_statement_of_account_final_copy';
  await page.setInputFiles('#upgrade-receipt', proofs.map((proof, i) => ({ name: `${long}_${i}.png.ots`, mimeType: 'application/octet-stream', buffer: Buffer.from(proof) })));
  await page.getByRole('button', { name: 'Check for confirmation', exact: true }).click();
  await expect(page.locator('.upgrade-progress')).toHaveText('Finished: 2 of 2 receipts checked.');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
