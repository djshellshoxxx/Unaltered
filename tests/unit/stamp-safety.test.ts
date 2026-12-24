import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashBlob } from '../../src/core/hash/hasher';
import { UnalteredError } from '../../src/core/errors';
import { stampBatch } from '../../src/core/ots/calendar';
import { serializeProof } from '../../src/core/ots/codec';
import { stripMetadata } from '../../src/core/strip';
import { coreText } from '../../src/ui/core-text';
import { revokeAll } from '../../src/ui/download';
import { restoreDefaults, settings } from '../../src/ui/state';
import { setEnabled } from '../../src/ui/store';
import { setLang, t } from '../../src/ui/strings';
import { mountAbout } from '../../src/ui/views/about';
import { mountSettings } from '../../src/ui/views/settings';
import { mountStamp, type StampView } from '../../src/ui/views/stamp';
import { makeJpeg } from '../helpers/images';
import { doc, FElement, installFakeDom } from './ui-fake-dom';

vi.mock('../../src/core/strip', async (original) => {
  const real = await original<typeof import('../../src/core/strip')>();
  return { ...real, stripMetadata: vi.fn(real.stripMetadata) };
});
vi.mock('../../src/core/hash/hasher', () => ({ hashBlob: vi.fn() }));
vi.mock('../../src/core/ots/calendar', async (original) => ({ ...await original<typeof import('../../src/core/ots/calendar')>(), stampBatch: vi.fn() }));

const digest = new Uint8Array(32);
const proof = serializeProof({ digest, root: { msg: digest, children: [], attestations: [
  { kind: 'pending', uri: 'https://alice.btc.calendar.opentimestamps.org' },
] } });
const calendars = [{ url: 'https://alice.btc.calendar.opentimestamps.org', ok: true }];
const realStrip = (await vi.importActual<typeof import('../../src/core/strip')>('../../src/core/strip')).stripMetadata;
const proto = FElement.prototype as unknown as { click?: () => void; remove?: () => void };

class Mem {
  data = new Map<string, string>();
  getItem(k: string): string | null { return this.data.get(k) ?? null; }
  setItem(k: string, v: string): void { this.data.set(k, v); }
  removeItem(k: string): void { this.data.delete(k); }
}

let restore: () => void;
let root: FElement;
let view: StampView;
let ask: ReturnType<typeof vi.fn<(message: string) => boolean>>;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(stripMetadata).mockImplementation(realStrip);
  setLang('en');
  restore = installFakeDom();
  Object.defineProperty(globalThis, 'localStorage', { value: new Mem(), configurable: true });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  ask = vi.fn<(message: string) => boolean>(() => false);
  vi.stubGlobal('confirm', ask);
  proto.click = function () {};
  proto.remove = function (this: FElement) { this.parentNode?.removeChild(this); };
  root = doc.createElement('section');
  doc.body.appendChild(root);
  view = mountStamp(root as never);
  vi.mocked(hashBlob).mockResolvedValue({ digest, hex: '0'.repeat(64), bytes: 3 });
  vi.mocked(stampBatch).mockImplementation(async (digests) => ({ proofs: digests.map(() => proof), calendars }));
});
afterEach(() => {
  revokeAll(); restoreDefaults(); restore(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  Reflect.deleteProperty(globalThis, 'localStorage');
  delete proto.click; delete proto.remove; setLang('en');
});

const cards = (): FElement[] => root.all().filter((n) => n.classList.contains('item'));
const buttonIn = (owner: FElement, label: string): FElement | undefined => owner.all().find((n) => n.tagName === 'BUTTON' && n.textContent === label);
const boxes = (owner: FElement): FElement[] => owner.all().filter((n) => n.tagName === 'INPUT' && n.getAttribute('type') === 'checkbox');
const linkNamed = (prefix: string): FElement | undefined => root.all().find((n) => n.tagName === 'A' && (n.getAttribute('download') ?? '').endsWith(prefix));
const createButton = (): FElement | undefined => root.all().find((n) => n.tagName === 'BUTTON' && n.classList.contains('big'));
const resultArea = (): FElement => root.querySelector('.stamp-result')!;
const text = (name: string): File => new File(['abc'], name);
const jpeg = (name: string): File => new File([makeJpeg() as BlobPart], name);
function check(box: FElement, value = true): void { box.checked = value; box.dispatch('change'); }
const press = (button: FElement): void => { button.focus(); button.dispatch('click'); };

async function settled(): Promise<void> {
  await vi.waitFor(() => expect(root.querySelector('progress')).toBeNull());
}
async function add(...files: File[]): Promise<void> {
  const picker = root.querySelector('#stamp-file')!;
  picker.files = files;
  picker.dispatch('change');
  await settled();
}
async function stampNote(name = 'a.txt'): Promise<FElement> {
  await add(text(name));
  const card = cards().at(-1)!;
  check(boxes(card)[0]!);
  createButton()!.dispatch('click');
  await vi.waitFor(() => expect(createButton()).toBeUndefined());
  return card;
}
async function stampPhoto(): Promise<FElement> {
  await add(jpeg('p.jpg'));
  linkNamed('p-cleaned.jpg')!.dispatch('click');
  createButton()!.dispatch('click');
  await vi.waitFor(() => expect(createButton()).toBeUndefined());
  return cards()[0]!;
}
function leaveIsGuarded(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  (globalThis as unknown as { window: EventTarget }).window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('a receipt that was never downloaded is not destroyed without a question', () => {
  it('Remove asks and keeps everything when declined', async () => {
    const card = await stampNote();
    buttonIn(card, t('common.remove'))!.dispatch('click');
    expect(ask).toHaveBeenCalledExactlyOnceWith(t('stamp.confirmDiscard'));
    expect(cards()).toHaveLength(1);
    expect(linkNamed('a.txt.ots')).toBeDefined();
    ask.mockReturnValue(true);
    buttonIn(card, t('common.remove'))!.dispatch('click');
    expect(cards()).toHaveLength(0);
  });

  it('switching cleaning asks, and a declined question restores the checkbox and the receipt', async () => {
    const card = await stampPhoto();
    const strip = card.querySelector('[data-key="strip"]')!;
    check(strip, false);
    expect(ask).toHaveBeenCalledExactlyOnceWith(t('stamp.confirmDiscard'));
    expect(strip.checked).toBe(true);
    expect(stripMetadata).toHaveBeenCalledOnce();
    expect(linkNamed('.ots')).toBeDefined();
    ask.mockReturnValue(true);
    check(strip, false);
    await settled();
    expect(linkNamed('.ots')).toBeUndefined();
    expect(card.querySelector('[data-key="strip"]')!.checked).toBe(false);
  });

  it('does not ask when nothing would be lost', async () => {
    await add(text('b.txt'));
    buttonIn(cards()[0]!, t('common.remove'))!.dispatch('click');
    const card = await stampNote();
    linkNamed('a.txt.ots')!.dispatch('click');
    buttonIn(card, t('common.remove'))!.dispatch('click');
    expect(ask).not.toHaveBeenCalled();
    expect(cards()).toHaveLength(0);
  });
});

describe('leaving the page', () => {
  it('is guarded only while a receipt is unsaved', async () => {
    await add(text('a.txt'));
    expect(leaveIsGuarded()).toBe(false);
    check(boxes(cards()[0]!)[0]!);
    createButton()!.dispatch('click');
    await vi.waitFor(() => expect(createButton()).toBeUndefined());
    expect(leaveIsGuarded()).toBe(true);
    linkNamed('a.txt.ots')!.dispatch('click');
    expect(leaveIsGuarded()).toBe(false);
  });

  it('is released by the receipts ZIP and by removing the file', async () => {
    await add(text('a.txt'), text('b.txt'));
    check(root.querySelector('#stamp-ack-all')!);
    createButton()!.dispatch('click');
    await vi.waitFor(() => expect(createButton()).toBeUndefined());
    expect(leaveIsGuarded()).toBe(true);
    buttonIn(root, t('stamp.zipReceipts'))!.dispatch('click');
    expect(leaveIsGuarded()).toBe(false);
    await stampNote('c.txt');
    expect(leaveIsGuarded()).toBe(true);
    ask.mockReturnValue(true);
    buttonIn(cards()[2]!, t('common.remove'))!.dispatch('click');
    expect(leaveIsGuarded()).toBe(false);
  });

  it('has every link of the static page that leaves the app open in a new tab', () => {
    const html = readFileSync(new URL('../../src/index.html', import.meta.url), 'utf8');
    const external = [...html.matchAll(/<a\b[^>]*\bhref="https?:[^"]*"[^>]*>/g)].map((m) => m[0]);
    expect(external.length).toBeGreaterThan(6);
    for (const tag of external) {
      expect(tag).toContain('target="_blank"');
      expect(tag).toContain('rel="noreferrer noopener"');
    }
  });
});

describe('focus while a receipt is created (WCAG 2.4.3)', () => {
  type Batch = Awaited<ReturnType<typeof stampBatch>>;
  let finish: (result: Batch) => void;
  let fail: (error: Error) => void;
  async function start(focusStart = true): Promise<void> {
    vi.mocked(stampBatch).mockImplementationOnce((_digests, cfg) => new Promise<Batch>((resolve, reject) => {
      finish = resolve;
      fail = reject;
      cfg?.signal?.addEventListener('abort', () => reject(new UnalteredError('ABORTED', 'Cancelled.')));
    }));
    await add(text('a.txt'));
    check(boxes(cards()[0]!)[0]!);
    if (focusStart) createButton()!.focus();
    createButton()!.dispatch('click');
  }
  const running = (): Promise<void> => vi.waitFor(() => expect(createButton()?.textContent ?? '').not.toBe(t('stamp.creating')));

  it('waits on the result area, then goes to the new receipt', async () => {
    await start();
    expect(doc.activeElement).toBe(resultArea());
    expect(resultArea().getAttribute('tabindex')).toBe('-1');
    finish({ proofs: [proof], calendars });
    await running();
    expect(doc.activeElement).toBe(linkNamed('a.txt.ots'));
  });

  it('goes to the first receipt of this run, not to one that was there before', async () => {
    await stampNote('old.txt');
    await add(text('b.txt'), text('c.txt'));
    check(root.querySelector('#stamp-ack-all')!);
    press(createButton()!);
    await running();
    expect(doc.activeElement).toBe(linkNamed('b.txt.ots'));
  });

  it('returns to the start button after an error', async () => {
    await start();
    fail(new UnalteredError('NET_TIMEOUT', 'A server took too long to answer.'));
    await running();
    expect(doc.activeElement).toBe(createButton());
  });

  it('returns to the start button after a cancel', async () => {
    await start(false);
    press(buttonIn(root, t('common.cancel'))!);
    await running();
    expect(doc.activeElement).toBe(createButton());
  });

  it('leaves someone alone who moved elsewhere', async () => {
    await start();
    const picker = root.querySelector('#stamp-file')!;
    picker.focus();
    finish({ proofs: [proof], calendars });
    await running();
    expect(doc.activeElement).toBe(picker);
  });

  it('does not take focus when the start button did not have it', async () => {
    await start(false);
    expect(doc.activeElement).not.toBe(resultArea());
    finish({ proofs: [proof], calendars });
    await running();
    expect(doc.activeElement).not.toBe(resultArea());
    expect(doc.activeElement).not.toBe(linkNamed('a.txt.ots'));
  });
});

describe('Settings', () => {
  it('moves focus to the advanced heading after Restore defaults', () => {
    const page = doc.createElement('section');
    doc.body.appendChild(page);
    settings.minCalendars = 1;
    mountSettings(page as never, () => {});
    press(buttonIn(page, t('settings.restore'))!);
    const heading = page.querySelector('.advanced')!.querySelector('h3')!;
    expect(heading.getAttribute('tabindex')).toBe('-1');
    expect(doc.activeElement).toBe(heading);
  });

  it.each([['en', 'button'], ['es', 'botón']] as const)('%s: says that a receipt is saved by a button, not by itself', (lang, word) => {
    setLang(lang);
    expect(t('settings.receiptsBody')).toContain(word);
  });
});

describe('the save row follows the receipt-list setting', () => {
  const row = (card: FElement): FElement | null => card.querySelector('.label-row');

  it('is added to and dropped from cards already drawn', async () => {
    const card = await stampNote();
    expect(row(card)).toBeNull();
    setEnabled(true);
    view.refreshSaveRows();
    expect(row(card)).not.toBeNull();
    setEnabled(false);
    view.refreshSaveRows();
    expect(row(card)).toBeNull();
  });

  it('no longer says "saved" once the list was deleted', async () => {
    setEnabled(true);
    const card = await stampNote();
    buttonIn(card, t('stamp.saveToList'))!.dispatch('click');
    expect(card.textContent).toContain(t('stamp.savedToList'));
    view.refreshSaveRows();
    expect(card.textContent).toContain(t('stamp.savedToList'));
    setEnabled(false);
    setEnabled(true);
    view.refreshSaveRows();
    expect(row(card)).not.toBeNull();
    expect(card.textContent).not.toContain(t('stamp.savedToList'));
  });
});

describe('share link', () => {
  it('is not offered on a page opened from disk, where it would not be a link', async () => {
    const card = await stampNote();
    expect(buttonIn(card, t('stamp.copyLink'))).toBeDefined();
    Object.assign((globalThis as unknown as { location: object }).location, { protocol: 'file:' });
    view.relabel();
    expect(buttonIn(card, t('stamp.copyLink'))).toBeUndefined();
    expect(card.textContent).not.toContain(t('stamp.linkNote'));
  });
});

describe('Copy buttons get their label back', () => {
  beforeEach(() => { vi.stubGlobal('navigator', { clipboard: { writeText: async () => {} } }); });

  async function twice(button: FElement): Promise<void> {
    vi.useFakeTimers();
    button.dispatch('click');
    await vi.advanceTimersByTimeAsync(500);
    expect(button.textContent).toBe(t('common.copied'));
    button.dispatch('click');
    await vi.advanceTimersByTimeAsync(1200);
    expect(button.textContent).toBe(t('common.copied'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(button.textContent).toBe(t('common.copy'));
  }

  it('after two quick presses on a Stamp card', async () => {
    await add(text('a.txt'));
    await twice(buttonIn(cards()[0]!, t('common.copy'))!);
  });

  it('on the node instructions in About', async () => {
    const page = doc.createElement('section');
    doc.body.appendChild(page);
    mountAbout(page as never);
    await twice(buttonIn(page, t('common.copy'))!);
  });
});

describe('a file too large to clean can still be stamped as it is', () => {
  it.each(['en', 'es'] as const)('%s: shows why, asks for the acknowledgement, then creates the receipt', async (lang) => {
    setLang(lang);
    view.relabel();
    const file = jpeg('big.jpg');
    Object.defineProperty(file, 'size', { value: 257 * 1024 * 1024 });
    await add(file);
    const card = cards()[0]!;
    expect(card.querySelector('.error')).toBeNull();
    const reason = coreText('This file is too large to clean safely in the browser.');
    expect(card.textContent).toContain(reason);
    expect(createButton()!.disabled).toBe(true);
    check(boxes(card)[1]!);
    expect(createButton()!.disabled).toBe(false);
    createButton()!.dispatch('click');
    await vi.waitFor(() => expect(createButton()).toBeUndefined());
    expect(linkNamed('big.jpg.ots')).toBeDefined();
  });

  it.each([['song.flac', [0x66, 0x4c, 0x61, 0x43, 0, 0, 0, 0x22]], ['song.aac', [0xff, 0xf1, 0x50, 0x80, 0x20, 0x1f, 0xfc, 0]]] as const)('%s behind an ID3 tag: shows why and asks, not "damaged"', async (name, audio) => {
    const emptyId3 = [0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0];
    await add(new File([Uint8Array.from([...emptyId3, ...audio])], name));
    const card = cards()[0]!;
    expect(card.querySelector('.error')).toBeNull();
    expect(card.textContent).toContain(t('stamp.stripUnsupportedWarn'));
    expect(card.textContent).toContain(t('stamp.unsupportedWarn'));
    check(boxes(card)[1]!);
    expect(createButton()!.disabled).toBe(false);
  });
});
