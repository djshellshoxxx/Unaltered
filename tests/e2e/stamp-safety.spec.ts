import { expect, test, type Page } from '@playwright/test';
import { cspViolations, installNetwork, watchViolations } from './helpers';

async function addNote(page: Page, name = 'a.txt'): Promise<void> {
  await page.setInputFiles('#stamp-file', { name, mimeType: 'text/plain', buffer: Buffer.from(`note ${name}`) });
  await page.locator('.item', { hasText: name }).getByLabel(/I understand and want to continue/).check();
}

test('an unsaved receipt is asked about before Remove, reload and Settings changes keep it', async ({ page, context }) => {
  await installNetwork(context);
  const violations = await watchViolations(page);
  await page.goto('/index.html#stamp');
  await addNote(page);
  await page.getByRole('button', { name: 'Create receipt' }).click();
  const receipt = page.getByRole('link', { name: 'Download receipt (a.txt.ots)' });
  await expect(receipt).toBeVisible();

  const questions: string[] = [];
  page.on('dialog', (dialog) => { questions.push(dialog.type()); void dialog.dismiss(); });
  await page.locator('.item .item-head').getByRole('button', { name: 'Remove', exact: true }).click();
  await expect.poll(() => questions).toEqual(['confirm']);
  await expect(receipt).toBeVisible();
  await page.evaluate(() => location.reload());
  await expect.poll(() => questions).toEqual(['confirm', 'beforeunload']);
  await expect(receipt).toBeVisible();

  // Settings changed after the card was drawn: the save row follows when Stamp is shown again.
  const row = page.locator('.item .label-row');
  for (const on of [true, false]) {
    await page.locator('#nav-settings').click();
    await page.getByLabel('Remember my receipts on this device').setChecked(on);
    await page.locator('#nav-stamp').click();
    await expect(row).toHaveCount(on ? 1 : 0);
  }

  await Promise.all([page.waitForEvent('download'), receipt.click()]);
  await page.reload();
  await expect(page.locator('.item')).toHaveCount(0);
  expect(questions).toEqual(['confirm', 'beforeunload']);
  expect(await cspViolations(page)).toEqual([]);
  expect(violations.list).toEqual([]);
});

test('a receipt saved from the QR certificate preview counts as saved', async ({ page, context }) => {
  await installNetwork(context);
  await page.goto('/index.html#stamp');
  await addNote(page);
  await page.getByRole('button', { name: 'Create receipt' }).click();
  await page.getByRole('button', { name: 'Preview QR certificate' }).click();
  await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'Save digital receipt (.ots)' }).click()]);
  await page.locator('.archival-preview').getByRole('button', { name: 'Close certificate preview' }).click();
  const questions: string[] = [];
  page.on('dialog', (dialog) => { questions.push(dialog.type()); void dialog.accept(); });
  await page.locator('.item .item-head').getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.locator('.item')).toHaveCount(0);
  await page.reload();
  expect(questions).toEqual([]);
});

test('keyboard focus waits at the result, then goes to the new receipt, and a held Enter does nothing more', async ({ page, context }) => {
  const chain = await installNetwork(context);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await context.route('https://*/digest', async (route) => { await held; await route.fallback(); });
  await page.goto('/index.html#stamp');
  await addNote(page);
  await page.getByRole('button', { name: 'Create receipt' }).focus();
  await page.keyboard.down('Enter');
  const result = page.locator('#stamp .stamp-result');
  await expect(result).toBeFocused();
  await expect(page.getByRole('button', { name: 'Creating receipt…' })).toBeDisabled();
  release();
  const receipt = page.getByRole('link', { name: 'Download receipt (a.txt.ots)' });
  await expect(receipt).toBeFocused();
  await receipt.evaluate((link) => link.addEventListener('click', () => link.setAttribute('data-clicks', `${Number(link.getAttribute('data-clicks')) + 1}`)));
  await page.keyboard.down('Enter'); // key repeat
  await page.keyboard.up('Enter');
  await page.keyboard.press('Enter');
  await expect(receipt).toHaveAttribute('data-clicks', '1');
  expect(chain.digestPosts).toHaveLength(3);
});

test('keyboard focus returns to Create receipt after Cancel, and a held Enter does not send again', async ({ page, context }) => {
  await installNetwork(context);
  let posts = 0;
  await context.route('https://*/digest', () => { posts++; /* never answered */ });
  await page.goto('/index.html#stamp');
  await addNote(page);
  const create = page.getByRole('button', { name: 'Create receipt' });
  await create.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => posts).toBe(3);
  await page.getByRole('button', { name: 'Cancel', exact: true }).focus();
  await page.keyboard.down('Enter');
  await expect(create).toBeFocused();
  await page.keyboard.down('Enter'); // key repeat
  await page.keyboard.up('Enter');
  await expect(create).toBeEnabled();
  expect(posts).toBe(3);
  await page.keyboard.press('Enter');
  await expect.poll(() => posts).toBe(6);
});

test('a click on Create receipt does not make the page jump', async ({ page, context }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await installNetwork(context);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await context.route('https://*/digest', async (route) => { await held; await route.fallback(); });
  await page.goto('/index.html#stamp');
  await addNote(page);
  await page.locator('#stamp .primary.big').evaluate((button) => {
    button.scrollIntoView({ block: 'end' });
    // Taken at the click itself: the test runner may scroll the button into view first.
    addEventListener('click', () => { document.documentElement.dataset.at = String(Math.round(scrollY)); }, { capture: true, once: true });
  });
  const scrolled = (): Promise<number> => page.evaluate(() => Math.round(scrollY));
  await page.getByRole('button', { name: 'Create receipt' }).click();
  const before = Number(await page.locator('html').getAttribute('data-at'));
  await expect(page.locator('#stamp .stamp-result')).toBeFocused();
  expect(await scrolled()).toBe(before);
  release();
  await expect(page.getByRole('link', { name: 'Download receipt (a.txt.ots)' })).toBeFocused();
  expect(await scrolled()).toBe(before);
});

test('keyboard focus moves to the Advanced heading after Restore defaults', async ({ page }) => {
  await page.goto('/index.html#settings');
  await page.locator('#settings .advanced input[type=checkbox]').first().uncheck();
  await expect(page.getByRole('button', { name: 'Restore defaults' })).toBeEnabled();
  await page.getByRole('button', { name: 'Restore defaults' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Advanced' })).toBeFocused();
});

test('a click on Restore defaults does not make the page jump', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  await page.goto('/index.html#settings');
  await page.locator('#settings .advanced input[type=checkbox]').first().uncheck();
  const restore = page.getByRole('button', { name: 'Restore defaults' });
  await restore.evaluate((button) => {
    button.scrollIntoView({ block: 'end' });
    addEventListener('click', () => { document.documentElement.dataset.at = String(Math.round(scrollY)); }, { capture: true, once: true });
  });
  await restore.click();
  await expect(page.getByRole('heading', { name: 'Advanced' })).toBeFocused();
  const before = Number(await page.locator('html').getAttribute('data-at'));
  expect(before).toBeGreaterThan(0);
  expect(await page.evaluate(() => Math.round(scrollY))).toBe(before);
});

for (const place of ['.archival-preview', '#site-guide', 'footer']) {
  test(`a user who clicked text in ${place} during a run is left there`, async ({ page, context }) => {
    await installNetwork(context);
    await page.goto('/index.html#stamp');
    await addNote(page);
    await page.getByRole('button', { name: 'Create receipt' }).click();
    await expect(page.getByRole('link', { name: 'Download receipt (a.txt.ots)' })).toBeVisible();
    await addNote(page, 'b.txt');
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    await context.route('https://*/digest', async (route) => { await held; await route.fallback(); });
    const create = page.getByRole('button', { name: 'Create receipt' });
    await expect(create).toBeEnabled();
    await create.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#stamp .stamp-result')).toBeFocused();
    if (place === '.archival-preview') await page.getByRole('button', { name: 'Preview QR certificate' }).first().click();
    const area = page.locator(place);
    await area.locator('p:visible, h3:visible, li:visible').last().click({ position: { x: 1, y: 1 } });
    release();
    await expect(page.getByRole('link', { name: 'Download receipt (b.txt.ots)' })).toBeVisible();
    await expect(area).toBeFocused();
    await expect(area).toHaveCSS('outline-style', 'none');
  });
}
