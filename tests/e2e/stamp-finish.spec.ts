import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { makeJpeg } from '../helpers/images';
import { cspViolations, installNetwork, watchViolations } from './helpers';

test('batch ZIP downloads, one acknowledgement, and no restamping of files that have receipts', async ({ page, context }) => {
  const chain = await installNetwork(context);
  const violations = await watchViolations(page);
  await page.goto('/index.html#stamp');
  const photo = { mimeType: 'image/jpeg', buffer: Buffer.from(makeJpeg()) };
  const note = { mimeType: 'text/plain', buffer: Buffer.from('note') };
  await page.setInputFiles('#stamp-file', [
    { name: 'p.jpg', ...photo }, { name: 'p.jpg', ...photo },
    { name: 'a.txt', ...note }, { name: 'b.txt', ...note },
  ]);
  await expect(page.locator('.digest')).toHaveCount(4);

  const copies = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download all cleaned copies (ZIP)' }).click();
  const zip = await readFile(await (await copies).path());
  expect(zip.includes('p-cleaned.jpg')).toBe(true);
  expect(zip.includes('p (2)-cleaned.jpg')).toBe(true);

  await page.getByLabel(/these 2 files may contain hidden data/).check();
  const create = page.locator('#stamp .actions .primary, .stamp .actions .primary');
  await expect(create).toHaveText('Create 4 receipts');
  await create.click();
  await expect(page.getByRole('link', { name: 'Download receipt (p (2)-cleaned.jpg.ots)' })).toBeVisible();

  const receipts = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download all receipts (ZIP)' }).click();
  expect((await readFile(await (await receipts).path())).includes('p (2)-cleaned.jpg.ots')).toBe(true);

  const posts = chain.digestPosts.length;
  await page.setInputFiles('#stamp-file', { name: 'c.txt', ...note });
  await expect(create).toHaveText('Create receipt');
  await expect(page.getByText('Files with a receipt: 4 of 5.')).toBeVisible();
  expect(chain.digestPosts.length).toBe(posts);

  await page.getByRole('button', { name: 'Remove all' }).click();
  await expect(page.locator('.item')).toHaveCount(0);
  await expect(page.locator('#stamp-file')).toBeFocused();
  expect(await cspViolations(page)).toEqual([]);
  expect(violations.list).toEqual([]);
});
