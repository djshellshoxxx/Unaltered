import AxeBuilder from '@axe-core/playwright';
import { readFile } from 'node:fs/promises';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { installNetwork } from './helpers';

// Spanish (longer text than English), a narrow phone, results on screen: the state the empty-page checks never see.
const LONG = `${'informe_definitivo_muy_largo_'.repeat(5)}.txt`;
const note = { name: LONG, mimeType: 'text/plain', buffer: Buffer.from('localized layout fixture') };

async function spanish(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => Object.defineProperty(navigator, 'languages', { get: () => ['es-ES'] }));
}

async function expectAccessible(page: Page, view: string): Promise<void> {
  const overflow = await page.evaluate(() => {
    const wide = [...document.querySelectorAll('body *')].filter((n) => !n.closest('pre, .sr-only, .skip') && n.getBoundingClientRect().right > window.innerWidth + 1);
    return { width: document.documentElement.scrollWidth - window.innerWidth, wide: wide.slice(0, 5).map((n) => `${n.tagName}.${n.className}`) };
  });
  expect(overflow, `${view}: horizontal overflow`).toEqual({ width: expect.any(Number), wide: [] });
  expect(overflow.width, view).toBeLessThanOrEqual(0);
  const small = await page.evaluate(() => {
    const bad: string[] = [];
    for (const n of document.querySelectorAll('a[href], button, select, summary, input:not(.file-input), .drop')) {
      const input = n as HTMLInputElement;
      const boxed = n.tagName === 'INPUT' && (input.type === 'checkbox' || input.type === 'radio');
      // WCAG exempts links inside a sentence.
      if (n.tagName === 'A' && n.parentElement?.tagName === 'P' && !n.classList.contains('button') && n.parentElement.textContent !== n.textContent) continue;
      const r = (boxed ? input.labels?.[0] ?? n : n).getBoundingClientRect();
      if (r.width > 0 && r.left >= 0 && (r.height < 43.5 || r.width < 43.5)) bad.push(`${n.tagName} ${n.textContent?.slice(0, 30)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    return bad;
  });
  expect(small, `${view}: targets under 44px`).toEqual([]);
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`), `${view}: axe`).toEqual([]);
}

for (const width of [360, 320]) {
  test(`Spanish views with results are accessible and reflow at ${width}px`, async ({ page, context }) => {
    await installNetwork(context);
    await spanish(context);
    await page.setViewportSize({ width, height: 740 });
    await page.goto('/index.html#settings');
    await expect(page.locator('html')).toHaveAttribute('lang', 'es');
    await page.getByRole('checkbox', { name: /Recordar/ }).check();

    await page.locator('#nav-stamp').click();
    await page.setInputFiles('#stamp-file', note);
    await page.locator('.item input[type=checkbox]').check();
    await page.getByRole('button', { name: /Crear recibo/ }).click();
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#stamp a[download]').first().click()]);
    const receipt = { name: `${LONG}.ots`, mimeType: 'application/octet-stream', buffer: await readFile((await download.path())!) };
    await page.locator('.label-row input').fill('etiqueta_sin_espacios_'.repeat(4));
    await page.getByRole('button', { name: /Guardar en la lista/ }).click();
    await expectAccessible(page, 'stamp');

    await page.locator('#nav-verify').click();
    await page.setInputFiles('#verify-file', note);
    await page.setInputFiles('#verify-receipt', receipt);
    await page.locator('#verify .actions .button.primary').first().click();
    await expect(page.locator('.verify-result .result')).toBeVisible();
    await page.setInputFiles('#batch-files', note);
    await page.setInputFiles('#batch-receipts', receipt);
    await page.locator('.batch-verify .button.primary').click();
    await expect(page.locator('.batch-results li')).toContainText('informe');
    await expectAccessible(page, 'verify');

    await page.locator('#nav-about').click();
    await page.locator('#about details.l2 summary').click();
    await expectAccessible(page, 'about');

    await page.locator('#nav-settings').click();
    await expect(page.locator('.receipt-list li')).toHaveCount(1);
    await expectAccessible(page, 'settings');
  });
}

test('forced colors keep the current view and expandable summaries distinguishable', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await page.goto('/index.html#about');
  const decoration = (id: string): Promise<string> => page.locator(id).evaluate((n) => getComputedStyle(n).textDecorationLine);
  expect(await decoration('#nav-about')).toBe('underline');
  expect(await decoration('#nav-stamp')).toBe('none');
  expect(await page.locator('#about details.l2 summary').evaluate((n) => getComputedStyle(n).display)).toBe('list-item');
});

test('the About copy button announces its outcome', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/index.html#about');
  await page.locator('#about details.l2 summary').click();
  await page.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(page.locator('#live')).toHaveText('Copied');
});

test('the refusal to run inside a frame is shown in the reader’s language', async ({ page, context }) => {
  await spanish(context);
  await page.route('http://127.0.0.1:4173/parent.html', (r) => r.fulfill({ contentType: 'text/html', body: '<iframe src="/index.html" width="600" height="400"></iframe>' }));
  await page.goto('/parent.html');
  const frame = page.frameLocator('iframe');
  await expect(frame.getByRole('alert')).toContainText('dentro de otra página');
  await expect(frame.locator('html')).toHaveAttribute('lang', 'es');
  // Nothing English may be left around the alert while the page is marked as Spanish.
  await expect(frame.locator('#skip, header, footer, #site-intro, #site-guide')).toHaveCount(0);
});
