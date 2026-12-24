import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UnalteredError } from '../../src/core/errors';
import { hashBlob } from '../../src/core/hash/hasher';
import { stampBatch } from '../../src/core/ots/calendar';
import { stripMetadata } from '../../src/core/strip';
import { serializeProof } from '../../src/core/ots/codec';
import { formatBytes, setLiveRegion } from '../../src/ui/dom';
import { revokeAll } from '../../src/ui/download';
import { setLang, t } from '../../src/ui/strings';
import { MAX_BUNDLE_BYTES, uniqueCopyName } from '../../src/ui/views/stamp-bundle';
import { mountStamp, type StampView } from '../../src/ui/views/stamp';
import { makeJpeg } from '../helpers/images';
import { doc, FElement, installFakeDom } from './ui-fake-dom';

vi.mock('../../src/core/strip', async (original) => {
  const real = await original<typeof import('../../src/core/strip')>();
  return { ...real, stripMetadata: vi.fn(real.stripMetadata) };
});
vi.mock('../../src/core/hash/hasher', () => ({ hashBlob: vi.fn() }));
vi.mock('../../src/core/ots/calendar', async (original) => ({ ...await original<typeof import('../../src/core/ots/calendar')>(), stampBatch: vi.fn() }));

let restore: () => void;
let root: FElement;
let live: FElement;
let view: StampView;
let saved: { name: string; blob: Blob }[];
const digest = new Uint8Array(32);
const proof = serializeProof({ digest, root: { msg: digest, children: [], attestations: [
  { kind: 'pending', uri: 'https://alice.btc.calendar.opentimestamps.org' },
] } });
const calendars = [{ url: 'https://alice.btc.calendar.opentimestamps.org', ok: true }];

const proto = FElement.prototype as unknown as { click?: () => void; remove?: () => void };

const realStrip = (await vi.importActual<typeof import('../../src/core/strip')>('../../src/core/strip')).stripMetadata;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(stripMetadata).mockImplementation(realStrip);
  setLang('en');
  restore = installFakeDom();
  saved = [];
  const blobs = new Map<string, Blob>();
  vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
    const url = `blob:${blobs.size}`;
    blobs.set(url, b as Blob);
    return url;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  proto.click = function (this: FElement) {
    saved.push({ name: this.getAttribute('download')!, blob: blobs.get(this.getAttribute('href')!)! });
  };
  proto.remove = function (this: FElement) { this.parentNode?.removeChild(this); };
  root = doc.createElement('section');
  live = doc.createElement('div');
  doc.body.appendChild(root);
  doc.body.appendChild(live);
  setLiveRegion(live as never);
  view = mountStamp(root as never);
  vi.mocked(hashBlob).mockResolvedValue({ digest, hex: '0'.repeat(64), bytes: 3 });
  vi.mocked(stampBatch).mockImplementation(async (digests) => ({ proofs: digests.map(() => proof), calendars }));
});
afterEach(() => {
  setLiveRegion(null as never); revokeAll(); restore(); vi.restoreAllMocks();
  delete proto.click; delete proto.remove; setLang('en');
});

const cards = (): FElement[] => root.all().filter((n) => n.classList.contains('item'));
const buttonIn = (owner: FElement, label: string): FElement | undefined => owner.all().find((n) => n.tagName === 'BUTTON' && n.textContent === label);
const boxes = (owner: FElement): FElement[] => owner.all().filter((n) => n.tagName === 'INPUT' && n.getAttribute('type') === 'checkbox');
const links = (): string[] => root.all().filter((n) => n.tagName === 'A').map((n) => n.getAttribute('download')!);
function check(box: FElement, value = true): void { box.checked = value; box.dispatch('change'); }
async function add(...files: File[]): Promise<void> {
  const before = cards().length;
  const picker = root.querySelector('#stamp-file')!;
  picker.files = files;
  picker.dispatch('change');
  await vi.waitFor(() => {
    expect(cards()).toHaveLength(before + files.length);
    expect(root.querySelector('progress')).toBeNull();
  });
}
const text = (name: string): File => new File(['abc'], name);
const jpeg = (name: string): File => new File([makeJpeg() as BlobPart], name);
const create = (): FElement | undefined => root.all().find((n) => n.tagName === 'BUTTON' && n.classList.contains('big'));
async function stampAll(): Promise<void> {
  create()!.dispatch('click');
  await vi.waitFor(() => expect(create()).toBeUndefined());
}

async function zipEntries(blob: Blob): Promise<string[]> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const names: string[] = [];
  for (let at = 0; view.getUint32(at, true) === 0x04034b50;) {
    const size = view.getUint32(at + 18, true);
    const len = view.getUint16(at + 26, true);
    names.push(new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + len)));
    at += 30 + len + size;
  }
  return names;
}

describe('retry after a cancelled or failed read', () => {
  it('re-queues the same file and keeps the cleaning choice', async () => {
    vi.mocked(hashBlob).mockRejectedValueOnce(new UnalteredError('INPUT_UNREADABLE', 'Could not read the file.'));
    const file = text('a.txt');
    await add(file);
    const card = cards()[0]!;
    buttonIn(card, t('stamp.retry'))!.focus();
    buttonIn(card, t('stamp.retry'))!.dispatch('click');
    // The retry control disappears; focus must not slide onto Cancel.
    expect(doc.activeElement).toBe(root.querySelector('#stamp-file'));
    await vi.waitFor(() => expect(card.querySelector('.digest')).not.toBeNull());
    expect(vi.mocked(hashBlob).mock.calls[1]![0]).toBe(file);
    expect(buttonIn(card, t('stamp.retry'))).toBeUndefined();
  });

  it('is not offered for a rejected file', async () => {
    await add(new File([Uint8Array.of(0xff, 0xd8, 0xff)], 'broken.jpg'));
    expect(cards()[0]!.querySelector('.error')).not.toBeNull();
    expect(buttonIn(cards()[0]!, t('stamp.retry'))).toBeUndefined();
  });
});

describe('files that already have a receipt are not stamped again', () => {
  it('stamps only the new files, counts only those, and keeps guidance for the existing receipt', async () => {
    await add(text('a.txt'));
    check(boxes(cards()[0]!)[0]!);
    await stampAll();
    await add(text('b.txt'), text('c.txt'));
    expect(create()!.textContent).toBe(t('stamp.createMany', { n: 2 }));
    expect(root.textContent).toContain(t('stamp.pendingTitle'));
    expect(root.textContent).toContain(t('stamp.partialReceipts', { n: 1, m: 3 }));
    check(boxes(cards()[1]!)[0]!);
    check(boxes(cards()[2]!)[0]!);
    await stampAll();
    expect(vi.mocked(stampBatch).mock.calls[1]![0]).toHaveLength(2);
    expect(root.textContent).not.toContain(t('stamp.partialReceipts', { n: 3, m: 3 }));
  });

  it('preserves earlier receipts and allows a retry when a later run fails', async () => {
    await add(text('a.txt'));
    check(boxes(cards()[0]!)[0]!);
    await stampAll();
    await add(text('b.txt'));
    check(boxes(cards()[1]!)[0]!);
    vi.mocked(stampBatch).mockRejectedValueOnce(new UnalteredError('NET_FAILED', 'Only 0 of the 1 required calendar servers accepted the fingerprint.'));
    create()!.dispatch('click');
    await vi.waitFor(() => expect(root.textContent).toContain('Only 0 of the 1'));
    expect(links()).toContain('a.txt.ots');
    expect(create()!.disabled).toBe(false);
    await stampAll();
    expect(links()).toEqual(expect.arrayContaining(['a.txt.ots', 'b.txt.ots']));
  });

  it('shows a partly failed calendar run as information', async () => {
    vi.mocked(stampBatch).mockResolvedValueOnce({ proofs: [proof], calendars: [...calendars, { url: 'https://bob.btc.calendar.opentimestamps.org', ok: false, error: 'The server answered with status 500.' }] });
    await add(text('a.txt'));
    check(boxes(cards()[0]!)[0]!);
    await stampAll();
    expect(root.textContent).toContain(t('stamp.calendarsPartial', { ok: 1, total: 2 }));
    expect(root.all().some((n) => n.getAttribute('role') === 'alert')).toBe(false);
  });
});

describe('batch actions', () => {
  it('acknowledges every listed file that needs it, naming the count', async () => {
    await add(text('a.txt'));
    expect(root.querySelector('#stamp-ack-all')).toBeNull();
    await add(text('b.txt'), jpeg('p.jpg'));
    expect(root.textContent).toContain(t('stamp.ackAll', { n: 2 }));
    check(root.querySelector('#stamp-ack-all')!);
    expect(boxes(cards()[0]!).every((b) => b.checked)).toBe(true);
    expect(boxes(cards()[1]!).every((b) => b.checked)).toBe(true);
    // The cleaned photo still has to be downloaded.
    expect(create()!.disabled).toBe(true);
  });

  it('downloads all cleaned copies and receipts with names that still pair', async () => {
    await add(jpeg('p.jpg'), jpeg('P.jpg'));
    buttonIn(root, t('stamp.zipCleaned'))!.dispatch('click');
    await vi.waitFor(() => expect(saved).toHaveLength(1));
    const copies = await zipEntries(saved[0]!.blob);
    expect(new Set(copies.map((n) => n.toLowerCase())).size).toBe(2);
    expect(copies.every((n) => n.endsWith('-cleaned.jpg'))).toBe(true);
    await vi.waitFor(() => expect(create()!.disabled).toBe(false));
    await stampAll();
    buttonIn(root, t('stamp.zipReceipts'))!.dispatch('click');
    expect((await zipEntries(saved[1]!.blob)).sort()).toEqual(copies.map((n) => `${n}.ots`).sort());
    expect(links()).toEqual(expect.arrayContaining(copies.map((n) => `${n}.ots`)));
  });

  it('numbers receipts of identically named original files', async () => {
    await add(text('a.txt'), text('a.txt'));
    check(root.querySelector('#stamp-ack-all')!);
    await stampAll();
    buttonIn(root, t('stamp.zipReceipts'))!.dispatch('click');
    expect(await zipEntries(saved[0]!.blob)).toEqual(['a.txt.ots', 'a.txt (2).ots']);
  });

  it('keeps a renamed copy name within the receipt name limit', () => {
    const long = `${'x'.repeat(250)}.jpg`;
    const first = uniqueCopyName(long, 'jpeg', []);
    const second = uniqueCopyName(long, 'jpeg', [first]);
    expect(second).not.toBe(first);
    // The shortened name is already unused; a third collision is numbered.
    const third = uniqueCopyName(long, 'jpeg', [first, second]);
    expect(third.endsWith(' (2)-cleaned.jpg')).toBe(true);
    for (const name of [second, third]) expect(Array.from(`${name}.ots`).length).toBeLessThanOrEqual(200);
    expect(MAX_BUNDLE_BYTES).toBe(256 * 1024 * 1024);
  });

  it('removes every file and returns focus to the picker', async () => {
    await add(text('a.txt'), text('b.txt'));
    const all = root.querySelector('#stamp-remove-all')!;
    all.focus();
    all.dispatch('click');
    expect(cards()).toHaveLength(0);
    expect(doc.activeElement).toBe(root.querySelector('#stamp-file'));
    expect(root.textContent).not.toContain(t('stamp.readySummary', { n: 0, m: 2 }));
  });

  it('cannot remove everything while a receipt is being created', async () => {
    vi.mocked(stampBatch).mockImplementation(() => new Promise(() => {}));
    await add(text('a.txt'), text('b.txt'));
    check(root.querySelector('#stamp-ack-all')!);
    create()!.dispatch('click');
    expect(root.querySelector('#stamp-remove-all')!.disabled).toBe(true);
    root.querySelector('#stamp-remove-all')!.dispatch('click');
    expect(cards()).toHaveLength(2);
  });

  it('announces the ready count once per settled batch and retains it across languages', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const spoken: string[] = [];
    Object.defineProperty(live, 'textContent', { configurable: true, set: (v: string) => { if (v) spoken.push(v); }, get: () => '' });
    const picker = root.querySelector('#stamp-file')!;
    picker.files = [text('a.txt'), text('b.txt')];
    picker.dispatch('change');
    await vi.waitFor(() => expect(root.all().filter((n) => n.classList.contains('digest'))).toHaveLength(2));
    await vi.runAllTimersAsync();
    expect(spoken).toEqual([t('stamp.readySummary', { n: 0, m: 2 })]);
    setLang('es');
    view.relabel();
    await vi.runAllTimersAsync();
    expect(spoken).toHaveLength(1);
    expect(root.textContent).toContain(t('stamp.readySummary', { n: 0, m: 2 }));
    vi.useRealTimers();
  });
});

const alerts = (): FElement[] => root.all().filter((n) => n.getAttribute('role') === 'alert');
const failRun = (): UnalteredError => new UnalteredError('NET_FAILED', 'Only 0 of the 1 required calendar servers accepted the fingerprint.');
const removeCard = (card: FElement): void => buttonIn(card, t('common.remove'))!.dispatch('click');

describe('mixed list after changes', () => {
  it('drops a failed run error once every remaining file has a receipt', async () => {
    await add(text('a.txt'));
    check(boxes(cards()[0]!)[0]!);
    await stampAll();
    await add(text('b.txt'));
    check(boxes(cards()[1]!)[0]!);
    vi.mocked(stampBatch).mockRejectedValueOnce(failRun());
    create()!.dispatch('click');
    await vi.waitFor(() => expect(alerts()).toHaveLength(1));
    removeCard(cards()[1]!);
    expect(alerts()).toHaveLength(0);
    expect(root.textContent).not.toContain('Only 0 of the 1');
    expect(root.textContent).toContain(t('stamp.pendingTitle'));
  });

  it('gives way to a file that is stamped under the name of a cleaned copy not yet downloaded', async () => {
    await add(jpeg('photo.jpg'));
    expect(links()).toEqual(['photo-cleaned.jpg']);
    await add(text('photo-cleaned.jpg'));
    expect(links()).toEqual(['photo (2)-cleaned.jpg']);
    expect(cards()[0]!.textContent).not.toContain(t('stamp.nameClash', { name: 'photo-cleaned.jpg' }));
  });

  it('notes a name clash when the cleaned copy is already downloaded, until it is gone', async () => {
    await add(jpeg('photo.jpg'));
    cards()[0]!.all().find((n) => n.tagName === 'A')!.dispatch('click');
    await add(jpeg('photo-cleaned.jpg'));
    check(boxes(cards()[1]!)[0]!, false);
    await vi.waitFor(() => expect(cards()[1]!.textContent).toContain(t('stamp.nameClash', { name: 'photo-cleaned.jpg' })));
    removeCard(cards()[0]!);
    expect(root.textContent).not.toContain(t('stamp.nameClash', { name: 'photo-cleaned.jpg' }));
  });

  it('mentions Try again in the hint only when a file can be retried', async () => {
    await add(new File([Uint8Array.of(0xff, 0xd8, 0xff)], 'broken.jpg'));
    expect(root.textContent).toContain(t('stamp.fixErrors'));
    vi.mocked(hashBlob).mockRejectedValueOnce(new UnalteredError('INPUT_UNREADABLE', 'Could not read the file.'));
    await add(text('a.txt'));
    expect(root.textContent).toContain(t('stamp.fixErrorsRetry'));
  });
});

describe('retry keeps the choices', () => {
  for (const how of ['failed', 'cancelled'] as const) {
    it(`keeps cleaning off after a ${how} read`, async () => {
      const file = jpeg('p.jpg');
      await add(file);
      vi.mocked(hashBlob).mockImplementationOnce((_blob, options) => how === 'failed'
        ? Promise.reject(new UnalteredError('INPUT_UNREADABLE', 'Could not read the file.'))
        : new Promise((_, reject) => options!.signal!.addEventListener('abort', () => reject(new UnalteredError('ABORTED', 'Cancelled.')))));
      check(boxes(cards()[0]!)[0]!, false);
      if (how === 'cancelled') await vi.waitFor(() => expect(hashBlob).toHaveBeenCalledTimes(2));
      if (how === 'cancelled') buttonIn(cards()[0]!, t('common.cancel'))!.dispatch('click');
      await vi.waitFor(() => expect(buttonIn(cards()[0]!, t('stamp.retry'))).toBeDefined());
      buttonIn(cards()[0]!, t('stamp.retry'))!.dispatch('click');
      await vi.waitFor(() => expect(cards()[0]!.querySelector('.digest')).not.toBeNull());
      expect(boxes(cards()[0]!)[0]!.checked).toBe(false);
      expect(vi.mocked(hashBlob).mock.lastCall![0]).toBe(file);
    });
  }
});

describe('ZIP downloads and notes', () => {
  const zipButton = (): FElement => root.querySelector('#stamp-zip-cleaned')!;
  function holdReads(result: Promise<ArrayBuffer>): void {
    vi.spyOn(Blob.prototype, 'arrayBuffer').mockReturnValue(result);
  }

  it('says why when the list changed while the archive was being read', async () => {
    await add(jpeg('a.jpg'), jpeg('b.jpg'), jpeg('c.jpg'));
    let release!: (value: ArrayBuffer) => void;
    holdReads(new Promise((resolve) => { release = resolve; }));
    zipButton().dispatch('click');
    expect(zipButton().textContent).toBe(t('stamp.zipWorking'));
    removeCard(cards()[2]!);
    release(new ArrayBuffer(1));
    await vi.waitFor(() => expect(root.textContent).toContain(t('stamp.zipChanged')));
    expect(saved).toHaveLength(0);
    expect(zipButton().textContent).toBe(t('stamp.zipCleaned'));
  });

  it('reports a failed archive once, without repeating it on unrelated steps', async () => {
    await add(jpeg('a.jpg'), jpeg('b.jpg'), text('c.txt'));
    holdReads(Promise.reject(new Error('nope')));
    zipButton().dispatch('click');
    await vi.waitFor(() => expect(alerts().map((n) => n.textContent)).toEqual([t('stamp.zipFailed')]));
    const alert = alerts()[0];
    check(boxes(cards()[2]!)[0]!);
    expect(alerts()[0]).toBe(alert);
  });

  it('releases the archive URL after a minute', async () => {
    await add(jpeg('a.jpg'), jpeg('b.jpg'));
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    zipButton().dispatch('click');
    await vi.waitFor(async () => { await vi.advanceTimersByTimeAsync(100); expect(saved).toHaveLength(1); });
    vi.mocked(URL.revokeObjectURL).mockClear();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('replaces the ZIP button above the size cap', async () => {
    await add(jpeg('a.jpg'), jpeg('b.jpg'));
    vi.spyOn(Blob.prototype, 'size', 'get').mockReturnValue(MAX_BUNDLE_BYTES);
    view.relabel();
    expect(zipButton()).toBeNull();
    expect(root.textContent).toContain(t('stamp.zipTooLarge', { max: formatBytes(MAX_BUNDLE_BYTES) }));
  });

  it('notes a removed colour profile', async () => {
    vi.mocked(stripMetadata).mockImplementationOnce(async (...args) => ({ ...await realStrip(...args), colorProfileRemoved: true }) as never);
    await add(jpeg('a.jpg'));
    expect(root.textContent).toContain(t('stamp.colorProfile'));
  });

  it('translates the pending guidance on a language switch', async () => {
    await add(text('a.txt'));
    check(boxes(cards()[0]!)[0]!);
    await stampAll();
    setLang('es');
    view.relabel();
    expect(root.textContent).toContain(t('stamp.pendingTitle'));
  });
});

describe('Remove all with receipts that were not downloaded', () => {
  async function stamped(): Promise<void> {
    await add(text('a.txt'), text('b.txt'));
    check(root.querySelector('#stamp-ack-all')!);
    await stampAll();
  }
  const removeEverything = (): void => root.querySelector('#stamp-remove-all')!.dispatch('click');

  it('asks first and keeps the list when declined', async () => {
    const ask = vi.fn(() => false);
    vi.stubGlobal('confirm', ask);
    await stamped();
    removeEverything();
    expect(ask).toHaveBeenCalledWith(t('stamp.confirmRemoveAll', { n: 2 }));
    expect(cards()).toHaveLength(2);
    ask.mockReturnValue(true);
    removeEverything();
    expect(cards()).toHaveLength(0);
    vi.unstubAllGlobals();
  });

  it('does not ask once the receipts ZIP was downloaded', async () => {
    const ask = vi.fn(() => false);
    vi.stubGlobal('confirm', ask);
    await stamped();
    buttonIn(root, t('stamp.zipReceipts'))!.dispatch('click');
    removeEverything();
    expect(ask).not.toHaveBeenCalled();
    expect(cards()).toHaveLength(0);
    vi.unstubAllGlobals();
  });
});
