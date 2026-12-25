// ADR-016: files are cleaned in a worker, in both builds, under the page's CSP and Trusted Types. Also checks with the
// browser's own decoders that cleaning never changes a picture.
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { concat, fromHex, groupHex } from '../../src/core/bytes';
import { stripMetadata } from '../../src/core/strip';
import { chunk, exifPayload } from '../helpers/images';
import { afterSoi, JPEG_ADOBE_RGB, JPEG_CMYK, JPEG_PROGRESSIVE, JPEG_RESTART, segment, withFillBytes } from '../helpers/jpeg-fixtures';
import { cspViolations, watchViolations } from './helpers';

const text = (s: string): Uint8Array => new TextEncoder().encode(s);
const METADATA = [segment(0xe1, exifPayload({ gps: true })), segment(0xfe, text('SECRET-COMMENT'))];

interface CleaningLog { requests: number; replies: string[]; terminated: number }
type LogWindow = Window & { __cleaning?: CleaningLog; __hashing?: boolean };

/** Counts cleaning requests and their replies. The hash worker's messages have other types. Holds no file data. */
function recordCleaning(): void {
  const log: CleaningLog = { requests: 0, replies: [], terminated: 0 };
  (window as LogWindow).__cleaning = log;
  const cleaning = new WeakSet<Worker>();
  const NativeWorker = window.Worker;
  window.Worker = class extends NativeWorker {
    constructor(url: string | URL, options?: WorkerOptions) {
      super(url, options);
      this.addEventListener('message', (event: MessageEvent<{ type?: string }>) => {
        if (cleaning.has(this)) log.replies.push(String(event.data?.type));
      });
    }
    override postMessage(message: unknown, options?: StructuredSerializeOptions | Transferable[]): void {
      if ((message as { type?: unknown } | null)?.type === 'clean') { cleaning.add(this); log.requests++; }
      else (window as LogWindow).__hashing = true;
      super.postMessage(message, Array.isArray(options) ? { transfer: options } : options);
    }
    override terminate(): void {
      if (cleaning.has(this)) log.terminated++;
      super.terminate();
    }
  };
}
const cleaningLog = (page: Page): Promise<CleaningLog | undefined> => page.evaluate(() => (window as LogWindow).__cleaning);

/** The page starts its workers from blob: URLs of inlined sources; start them from `body` instead. */
async function replaceWorkerSource(page: Page, body: string): Promise<void> {
  await page.addInitScript((source) => {
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (obj: Blob | MediaSource): string =>
      create(obj instanceof Blob && obj.type === 'text/javascript' ? new Blob([source], { type: 'text/javascript' }) : obj);
  }, body);
}

async function downloadCleaned(page: Page): Promise<Buffer> {
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: /Download cleaned copy/ }).click()]);
  return readFile((await download.path())!);
}

const dirty = Buffer.from(afterSoi(JPEG_RESTART, ...METADATA));

for (const build of ['multi-file', 'single-file'] as const) {
  test(`${build} build cleans in a worker without a policy violation and fingerprints the cleaned copy`, async ({ page, context, browserName }) => {
    await page.addInitScript(recordCleaning);
    const violations = await watchViolations(page);
    if (build === 'single-file') {
      const { version } = JSON.parse(await readFile('package.json', 'utf8')) as { version: string };
      await context.setOffline(true);
      await page.goto(`${pathToFileURL(resolve('dist', `unaltered-${version}.html`)).href}#stamp`);
    } else await page.goto('/index.html#stamp');
    await page.setInputFiles('#stamp-file', { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: dirty });
    const cleaned = await downloadCleaned(page);
    expect(cleaned.equals(Buffer.from(JPEG_RESTART))).toBe(true);
    await expect(page.locator('.digest')).toHaveText(groupHex(createHash('sha256').update(cleaned).digest('hex')));
    // WebKit cannot read a file:// page's Blob inside a worker; there the page's own thread gives the same answer.
    const replies = browserName === 'webkit' && build === 'single-file' ? ['ready', 'error'] : ['ready', 'done'];
    expect(await cleaningLog(page)).toEqual({ requests: 1, replies, terminated: 1 });
    expect(await cspViolations(page)).toEqual([]);
    expect(violations.list).toEqual([]);
  });
}

test('Cancel stops a worker that is busy cleaning', async ({ page }) => {
  await page.addInitScript(recordCleaning);
  await replaceWorkerSource(page, "self.onmessage = () => { self.postMessage({ type: 'ready' }); for (;;); };");
  await page.goto('/index.html#stamp');
  await page.setInputFiles('#stamp-file', { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: dirty });
  await expect.poll(async () => (await cleaningLog(page))?.replies).toEqual(['ready']);
  await page.locator('.item').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.locator('.item .error')).toContainText('Cancelled.');
  expect(await cleaningLog(page)).toEqual({ requests: 1, replies: ['ready'], terminated: 1 });
  await expect(page.locator('.digest')).toHaveCount(0);
});

for (const [label, prepare] of [
  ['the worker fails', (page: Page) => replaceWorkerSource(page, "self.onmessage = () => self.postMessage({ type: 'error' });")],
  ['there are no workers', (page: Page) => page.addInitScript(() => { Reflect.deleteProperty(window, 'Worker'); })],
] as const) {
  test(`the page cleans the file itself when ${label}`, async ({ page }) => {
    await prepare(page);
    await page.goto('/index.html#stamp');
    await page.setInputFiles('#stamp-file', { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: dirty });
    expect((await downloadCleaned(page)).equals(Buffer.from(JPEG_RESTART))).toBe(true);
  });
}

test('a contradictory worker answer cannot turn a refused file into a cleaned copy', async ({ page }) => {
  await page.addInitScript(recordCleaning);
  await replaceWorkerSource(page, `self.onmessage = async ({ data }) => self.postMessage({ type: 'done',
    result: { kind: 'cleaned', reason: 'refused', output: new Uint8Array(await data.blob.arrayBuffer()), removed: [] } });`);
  await page.goto('/index.html#stamp');
  await page.setInputFiles('#stamp-file', { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: dirty.subarray(0, -2) }); // no end marker
  await expect(page.locator('.item .error')).toContainText('The JPEG ends unexpectedly.');
  expect(await cleaningLog(page)).toEqual({ requests: 1, replies: ['done'], terminated: 1 });
  await expect(page.locator('.digest')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Download cleaned copy/ })).toHaveCount(0);
});

test('the page keeps responding while a large picture is cleaned', async ({ page }) => {
  const directory = await mkdtemp(join(tmpdir(), 'unaltered-strip-'));
  try {
    // One 96 MiB image chunk: only its length and checksum matter to the cleaner, which never decompresses it.
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', Uint8Array.of(0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0)),
      chunk('tEXt', text('Author\0SECRET')), chunk('IDAT', new Uint8Array(96 * 1024 * 1024)), chunk('IEND')]);
    const path = join(directory, 'large.png');
    await writeFile(path, png);
    await page.addInitScript(recordCleaning);
    await page.addInitScript(() => {
      // Longest time the page's thread was unavailable from the cleaning request until the cleaned copy went to hashing.
      const w = window as LogWindow & { __longest?: number; __cleaningMs?: number };
      let last = 0;
      let start = 0;
      const tick = (): void => {
        const log = w.__cleaning!;
        const now = performance.now();
        if (start === 0) {
          if (log.requests > 0) start = now;
        } else if (w.__cleaningMs === undefined) {
          w.__longest = Math.max(w.__longest ?? 0, now - last);
          if (w.__hashing) w.__cleaningMs = now - start;
        }
        last = now;
        setTimeout(tick, 0);
      };
      tick();
    });
    await page.goto('/index.html#stamp');
    await page.setInputFiles('#stamp-file', path);
    await expect(page.locator('.item .digest')).toBeVisible({ timeout: 45_000 });
    const timing = await page.evaluate(() => {
      const w = window as LogWindow & { __longest?: number; __cleaningMs?: number };
      return { longest: w.__longest ?? Infinity, cleaning: w.__cleaningMs ?? 0 };
    });
    console.log(`strip-worker responsiveness ${JSON.stringify(timing)}`);
    expect(await cleaningLog(page)).toEqual({ requests: 1, replies: ['ready', 'done'], terminated: 1 });
    // On the page's thread the longest gap would be the whole cleaning time. In WebKit it was 27 to 34 % of it while the
    // cleaned bytes became a Blob in one piece.
    expect(timing.longest).toBeLessThan(Math.max(100, timing.cleaning / 5));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const be32 = (n: number): Uint8Array => Uint8Array.of(n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
/** A 9x5 picture with `before` between its header and its data. */
function png(depth: number, color: number, channels: number, ...before: Uint8Array[]): Uint8Array {
  const stride = 1 + Math.ceil((9 * channels * depth) / 8);
  const raw = Uint8Array.from({ length: 5 * stride }, (_, i) => (i % stride === 0 ? 0 : (i * 37) & 255));
  return concat(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), chunk('IHDR', concat(be32(9), be32(5), Uint8Array.of(depth, color, 0, 0, 0))),
    chunk('tEXt', text('Author\0SECRET')), ...before, chunk('IDAT', deflateSync(raw)), chunk('IEND'));
}

type PictureType = 'image/jpeg' | 'image/png';
const decode = (page: Page, bytes: Uint8Array, type: PictureType): Promise<{ size: string; pixels: string }> => page.evaluate(async ([data, mime]) => {
  const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: mime }));
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const context = canvas.getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  return { size: `${bitmap.width}x${bitmap.height}`, pixels: Array.from(context.getImageData(0, 0, canvas.width, canvas.height).data).join() };
}, [Buffer.from(bytes).toString('base64'), type] as const);

/** Cleans a picture and decodes it before and after. */
async function cleanAndDecode(page: Page, label: string, type: PictureType, input: Uint8Array) {
  const result = await stripMetadata(new Blob([input as BlobPart]));
  if (result.kind !== 'cleaned') throw new Error(`${label}: ${JSON.stringify(result)}`);
  const output = new Uint8Array(await result.output.arrayBuffer());
  expect(Buffer.from(output).includes('SECRET'), label).toBe(false);
  const [before, after] = [await decode(page, input, type), await decode(page, output, type)];
  expect(new Set(before.pixels.split(',')).size, `${label}: the test picture must not be blank`).toBeGreaterThan(1);
  return { result, before, after };
}

test('pictures decode to the same pixels before and after cleaning', async ({ page }) => {
  const longAdobe = (jpeg: Uint8Array): Uint8Array => {
    const at = jpeg.findIndex((v, i) => v === 0xff && jpeg[i + 1] === 0xee);
    return concat(jpeg.subarray(0, at), segment(0xee, concat(jpeg.subarray(at + 4, at + 16), Uint8Array.of(0, 0))), jpeg.subarray(at + 16));
  };
  const palette = chunk('PLTE', Uint8Array.from({ length: 768 }, (_, i) => (i * 5) & 255));
  const pictures: [string, PictureType, Uint8Array][] = [
    ['baseline with restart markers', 'image/jpeg', JPEG_RESTART], ['progressive', 'image/jpeg', JPEG_PROGRESSIVE],
    ['CMYK', 'image/jpeg', JPEG_CMYK], ['RGB', 'image/jpeg', JPEG_ADOBE_RGB],
    ['RGB with an over-long Adobe header', 'image/jpeg', longAdobe(JPEG_ADOBE_RGB)],
    ['fill bytes before markers', 'image/jpeg', withFillBytes(JPEG_RESTART)], ['progressive with fill bytes', 'image/jpeg', withFillBytes(JPEG_PROGRESSIVE)],
    ['greyscale PNG', 'image/png', png(8, 0, 1)], ['1-bit PNG', 'image/png', png(1, 0, 1)], ['16-bit RGBA PNG', 'image/png', png(16, 6, 4)],
    ['RGB PNG with transparency', 'image/png', png(8, 2, 3, chunk('tRNS', Uint8Array.of(0, 38, 0, 75, 0, 112)))],
    ['palette PNG with transparency', 'image/png', png(8, 3, 1, palette, chunk('tRNS', Uint8Array.from({ length: 200 }, (_, i) => i)))],
    ['PNG with the usual gamma', 'image/png', png(8, 2, 3, chunk('gAMA', be32(45455)))],
    ['PNG marked as sRGB, with the usual gamma', 'image/png', png(8, 2, 3, chunk('sRGB', Uint8Array.of(0)), chunk('gAMA', be32(45455)))],
  ];
  await page.goto('/index.html');
  for (const [label, type, picture] of pictures) {
    const { result, before, after } = await cleanAndDecode(page, label, type, type === 'image/jpeg' ? afterSoi(picture, ...METADATA) : picture);
    expect(after, label).toEqual(before);
    expect(result, label).not.toHaveProperty('colorProfileRemoved');
    expect(result, label).not.toHaveProperty('orientation');
  }
});

// Little-endian TIFF blocks written out by hand: orientation 6 only in the Exif directory, and orientation 6 then 1.
const CAMERA_DIRECTORY_TURNED = fromHex('49492a0008000000' + '0100' + '6987040001000000' + '1a000000' + '00000000' + '0100' + '1201030001000000' + '06000000' + '00000000');
const TWO_VALUES_TURNED_FIRST = fromHex('49492a0008000000' + '0200' + '1201030001000000' + '06000000' + '1201030001000000' + '01000000' + '00000000');

test('a cleaned picture that displays differently is always reported as such', async ({ page, browserName }) => {
  const primaries = (...n: number[]): Uint8Array => chunk('cHRM', concat(...n.map(be32)));
  const turned = exifPayload({ orientation: 6 });
  const upright = exifPayload({ orientation: 1 });
  const exif = (payload: Uint8Array): Uint8Array => chunk('eXIf', payload.subarray(6));
  const cases: [string, PictureType, Uint8Array, 'colours' | 'rotation'][] = [
    ['cICP Display P3', 'image/png', png(8, 2, 3, chunk('cICP', Uint8Array.of(12, 13, 0, 1))), 'colours'],
    ['cICP HDR', 'image/png', png(8, 2, 3, chunk('cICP', Uint8Array.of(9, 16, 0, 1))), 'colours'],
    ['cICP next to sRGB', 'image/png', png(8, 2, 3, chunk('sRGB', Uint8Array.of(0)), chunk('cICP', Uint8Array.of(12, 13, 0, 1))), 'colours'],
    ['linear gamma', 'image/png', png(8, 2, 3, chunk('gAMA', be32(100000))), 'colours'],
    ['Display P3 primaries', 'image/png', png(8, 2, 3, chunk('gAMA', be32(45455)), primaries(31270, 32900, 68000, 32000, 26500, 69000, 15000, 6000)), 'colours'],
    ['sRGB primaries', 'image/png', png(8, 2, 3, chunk('gAMA', be32(45455)), primaries(31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000)), 'colours'],
    ['turned PNG, then a second block', 'image/png', png(8, 2, 3, exif(turned), exif(upright)), 'rotation'],
    ['turned JPEG, then a second block', 'image/jpeg', afterSoi(JPEG_RESTART, segment(0xe1, turned), segment(0xe1, upright)), 'rotation'],
    ['turned JPEG with a non-zero padding byte', 'image/jpeg', afterSoi(JPEG_RESTART, segment(0xe1, concat(text('Exif\0'), Uint8Array.of(0xff), turned.subarray(6)))), 'rotation'],
    ['JPEG turned only by the camera directory', 'image/jpeg', afterSoi(JPEG_RESTART, segment(0xe1, concat(text('Exif\0\0'), CAMERA_DIRECTORY_TURNED))), 'rotation'],
    ['JPEG with a second, upright value', 'image/jpeg', afterSoi(JPEG_RESTART, segment(0xe1, concat(text('Exif\0\0'), TWO_VALUES_TURNED_FIRST))), 'rotation'],
  ];
  await page.goto('/index.html');
  for (const [label, type, picture, change] of cases) {
    const { result, before, after } = await cleanAndDecode(page, label, type, picture);
    // Engines differ in what they honour. In Chromium each of these pictures really does change.
    if (browserName === 'chromium') expect(after, label).not.toEqual(before);
    expect(result, label).toMatchObject(change === 'colours' ? { colorProfileRemoved: true } : { orientation: 6 });
  }
});
