// Upgrading a whole stamp batch in the Verify view: one shared session, per-receipt results, one ZIP.
// The real upgrade() runs against a fake fetch, so no request leaves the test.
import { sha256 } from '@noble/hashes/sha2.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromHex } from '../../src/core/bytes';
import { stampBatch } from '../../src/core/ots/calendar';
import { serializeProof, serializeTree } from '../../src/core/ots/codec';
import { LIVENESS_CANARIES } from '../../src/core/ots/liveness';
import type { TsNode } from '../../src/core/ots/types';
import { revokeAll } from '../../src/ui/download';
import { restoreDefaults, settings } from '../../src/ui/state';
import { setLang, t } from '../../src/ui/strings';
import { mountVerify, type VerifyView } from '../../src/ui/views/verify';
import { routerFetch } from '../helpers/chain';
import { doc, type FElement, installFakeDom } from './ui-fake-dom';

const ALICE = 'https://alice.btc.calendar.opentimestamps.org';
const BOB = 'https://bob.btc.calendar.opentimestamps.org';

let restore: () => void;
let root: FElement;
let view: VerifyView;
let requests: string[];
let blobs: Blob[];
/** Answers a commitment lookup. */
let answer: (url: URL) => Promise<Response>;

beforeEach(() => {
  setLang('en');
  restore = installFakeDom();
  root = doc.createElement('section');
  doc.body.appendChild(root);
  view = mountVerify(root as never);
  requests = [];
  blobs = [];
  vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => `blob:test/${blobs.push(b as Blob)}`);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.stubGlobal('fetch', async (input: string) => {
    requests.push(String(input));
    return answer(new URL(String(input)));
  });
  answer = async (url) => confirmed(url);
});
afterEach(() => { revokeAll(); restore(); setLang('en'); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function confirmed(url: URL): Response {
  const commitment = fromHex(url.pathname.split('/').pop()!);
  const end: TsNode = { msg: sha256(commitment), attestations: [{ kind: 'bitcoin', height: 800_000 }], children: [] };
  return new Response(serializeTree({ msg: commitment, attestations: [], children: [{ op: { kind: 'sha256' }, node: end }] }) as BodyInit, { status: 200 });
}
const pendingReply = (): Response => new Response('Pending', { status: 404 });

/** Genuine receipts from one stamp batch: distinct files that converge on one pending commitment per calendar. */
async function stamped(count: number, calendar = ALICE, seed = 1): Promise<Uint8Array[]> {
  const accept = routerFetch((url, init) => new Response(serializeTree({ msg: init.body as Uint8Array, children: [], attestations: [{ kind: 'pending', uri: url.origin }] }) as BodyInit));
  const result = await stampBatch(Array.from({ length: count }, (_, i) => sha256(Uint8Array.of(seed, i))), {
    calendars: [calendar], minAccepted: 1, net: { fetchImpl: accept }, randomBytes: (n) => new Uint8Array(n).fill(seed),
  });
  return result.proofs;
}

const fileOf = (name: string, bytes: Uint8Array) => ({ name, size: bytes.length, arrayBuffer: async () => bytes.slice().buffer });
function choose(...files: unknown[]): void {
  const input = root.querySelector('#upgrade-receipt')!;
  input.files = files;
  input.dispatch('change');
}
const out = (): FElement => root.querySelector('.upgrade-result')!;
const items = (): FElement[] => out().all().filter((n) => n.tagName === 'LI' && n.getAttribute('data-status') !== null);
const statuses = (): string[] => items().map((n) => n.getAttribute('data-status')!);
const links = (): FElement[] => out().all().filter((n) => n.tagName === 'A' && n.getAttribute('download') !== null);
async function run(done = t('upgrade.notVerification')): Promise<void> {
  root.querySelector('#upgrade-run')!.dispatch('click');
  await vi.waitFor(() => expect(out().textContent).toContain(done));
}

describe('batch upgrade', () => {
  it('asks each calendar once for a shared commitment and upgrades every receipt', async () => {
    const [a, b, c] = await stamped(3);
    choose(fileOf('a.jpg.ots', a!), fileOf('b.jpg.ots', b!), fileOf('c.jpg.ots', c!));
    await run();
    expect(requests).toHaveLength(1);
    expect(statuses()).toEqual(['added', 'added', 'added']);
    expect(links().map((a) => a.getAttribute('download'))).toEqual(['a.jpg.upgraded.ots', 'b.jpg.upgraded.ots', 'c.jpg.upgraded.ots', 'unaltered-upgraded-receipts.zip']);
    expect(out().textContent).toContain(t('upgrade.done', { n: 3, m: 3 }));
    expect(root.querySelector('.result-VERIFIED')).toBeNull();
    const zip = new Uint8Array(await blobs.at(-1)!.arrayBuffer());
    const text = new TextDecoder('latin1').decode(zip);
    for (const name of ['a.jpg.upgraded.ots', 'b.jpg.upgraded.ots', 'c.jpg.upgraded.ots']) expect(text).toContain(name);
  });

  it('does not say that Bitcoin data was added when the receipt already held the same data', async () => {
    // As the reference client leaves it: the completed path beside the pending entry it came from.
    const digest = sha256(Uint8Array.of(1));
    const end: TsNode = { msg: sha256(digest), attestations: [{ kind: 'bitcoin', height: 800_000 }], children: [] };
    const both = serializeProof({ digest, root: { msg: digest, attestations: [{ kind: 'pending', uri: ALICE }], children: [{ op: { kind: 'sha256' }, node: end }] } });
    choose(fileOf('a.ots', both));
    await run(t('upgrade.alreadyConfirmed'));
    expect(out().textContent).not.toContain(t('upgrade.confirmed'));
    expect(links()).toHaveLength(1); // the shorter receipt is still offered
    choose(fileOf('a.ots', both), fileOf('b.ots', (await stamped(1))[0]!));
    await run();
    expect(statuses()).toEqual(['present', 'added']);
  });

  it('starts a new session for the next run', async () => {
    answer = async () => pendingReply();
    const [a, b] = await stamped(2);
    choose(fileOf('a.ots', a!), fileOf('b.ots', b!));
    await run();
    root.querySelector('#upgrade-run')!.dispatch('click');
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests).toHaveLength(2);
  });

  it('keeps going past a damaged or unreadable receipt, and offers no ZIP for a single changed file', async () => {
    const broken = { name: 'gone.ots', size: 10, arrayBuffer: async () => { throw new Error('/srv/x/secret'); } };
    choose(fileOf('bad.ots', Uint8Array.of(1, 2, 3)), broken, fileOf('good.ots', (await stamped(1))[0]!));
    await run();
    expect(statuses()).toEqual(['invalid', 'unreadable', 'added']);
    expect(links()).toHaveLength(1);
    expect(out().textContent).not.toContain('secret');
  });

  it('keeps unique names in the ZIP when two receipts share a name', async () => {
    const [a, b] = await stamped(2);
    choose(fileOf('a.ots', a!), fileOf('a.ots', b!));
    await run();
    const text = new TextDecoder('latin1').decode(await blobs.at(-1)!.arrayBuffer());
    expect(text).toContain('a (2).upgraded.ots');
  });

  it('keeps the name of an already upgraded receipt that is upgraded again', async () => {
    const [a, b] = await stamped(2);
    choose(fileOf('a.jpg.upgraded.ots', a!), fileOf('b.jpg.ots', b!));
    await run();
    expect(links()[0]!.getAttribute('download')).toBe('a.jpg.upgraded.ots');
    expect(out().textContent).toContain(t('upgrade.sameName'));
    expect(out().textContent).not.toContain(t('upgrade.newFiles'));
  });

  it('warns that a single re-upgraded receipt downloads under the name it already has', async () => {
    choose(fileOf('a.jpg.upgraded.ots', (await stamped(1))[0]!));
    await run(t('upgrade.confirmed'));
    expect(out().textContent).toContain(t('upgrade.sameName'));
    expect(out().textContent).not.toContain(t('upgrade.newFile'));
  });

  it('shows the reachability hint once per calendar, not once per receipt', async () => {
    const canaries = new Set(LIVENESS_CANARIES.map((c) => c.commitment));
    answer = async () => { throw new TypeError('blocked'); };
    const receipts = [...await stamped(1, ALICE, 1), ...await stamped(1, ALICE, 2), ...await stamped(1, BOB, 3)];
    choose(...receipts.map((r, i) => fileOf(`${i}.ots`, r)));
    await run();
    expect(statuses()).toEqual(['unanswered', 'unanswered', 'unanswered']);
    const hints = root.querySelector('.upgrade-liveness')!.all().filter((n) => n.tagName === 'LI');
    expect(hints.map((n) => n.textContent.split(':')[0])).toEqual([new URL(ALICE).host, new URL(BOB).host]);
    expect(requests.filter((u) => canaries.has(u.split('/').pop()!))).toHaveLength(2);
    expect(links()).toHaveLength(0);
  });

  it('cancels without discarding finished receipts', async () => {
    let held = false;
    answer = (url) => {
      if (!held) { held = true; return Promise.resolve(confirmed(url)); }
      return new Promise(() => {});
    };
    const receipts = [...await stamped(1, ALICE, 1), ...await stamped(1, ALICE, 2), ...await stamped(1, ALICE, 3)];
    choose(...receipts.map((r, i) => fileOf(`${i}.ots`, r)));
    root.querySelector('#upgrade-run')!.dispatch('click');
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(out().textContent).toContain(t('upgrade.progress', { n: 2, m: 3 }));
    expect(statuses()).toEqual(['added']);
    root.querySelector('#upgrade-cancel')!.dispatch('click');
    expect(out().textContent).toContain(t('upgrade.cancelled', { n: 1, m: 3 }));
    expect(statuses()).toEqual(['added']);
    expect(links()).toHaveLength(1);
    expect(root.querySelector('#upgrade-run')!.disabled).toBe(false);
    expect(requests).toHaveLength(2);
  });

  const rowText = (i: number): string => items()[i]!.textContent;
  const pendingAt = (uri: string): Uint8Array => {
    const digest = sha256(Uint8Array.of(9));
    return serializeProof({ digest, root: { msg: digest, children: [], attestations: [{ kind: 'pending', uri }] } });
  };

  it('says on its own row that a receipt names a calendar this app does not contact', async () => {
    const [a] = await stamped(1);
    choose(fileOf('good.ots', a!), fileOf('elsewhere.ots', pendingAt('https://calendar.example.org')));
    await run();
    expect(statuses()).toEqual(['added', 'unknown']);
    expect(rowText(1)).toContain(t('upgrade.status.unknown'));
    expect(rowText(1)).toContain(t('upgrade.unknownCalendar', { hosts: 'https://calendar.example.org' }));
    expect(rowText(0)).not.toContain('example.org');
    expect(out().textContent.split('example.org')).toHaveLength(2);
    expect(requests).toHaveLength(1);
  });

  it.each([
    ['an HTTP error', async () => new Response('x', { status: 500 }), '500'],
    ['an unusable answer', async () => new Response('', { status: 200 }), new URL(BOB).host],
  ])('says on its own row that a calendar failed with %s', async (_name, reply, detail) => {
    answer = async (url) => (url.origin === BOB ? reply() : confirmed(url));
    choose(fileOf('good.ots', (await stamped(1))[0]!), fileOf('bob.ots', (await stamped(1, BOB, 5))[0]!));
    await run();
    expect(statuses()).toEqual(['added', 'failed']);
    expect(rowText(1)).toContain(new URL(BOB).host);
    expect(rowText(1)).toContain(detail);
    expect(out().textContent.split(new URL(BOB).host)).toHaveLength(2);
  });

  it('words the shared unreadable notes for a batch', async () => {
    const canaries = new Set<string>(LIVENESS_CANARIES.map((c) => c.commitment));
    answer = async (url) => {
      if (url.origin !== BOB) return confirmed(url);
      if (canaries.has(url.pathname.split('/').pop()!)) return confirmed(url);
      throw new TypeError('blocked');
    };
    choose(fileOf('good.ots', (await stamped(1))[0]!), fileOf('bob.ots', (await stamped(1, BOB, 5))[0]!));
    await run();
    expect(out().textContent).toContain(t('upgrade.unreadableBatch'));
    expect(out().textContent).not.toContain('Your receipt is still pending');
    expect(out().textContent).not.toContain('your receipt is');
  });

  it('keeps the finished rows in place when the run ends, so they are not announced again', async () => {
    let release!: () => void;
    let calls = 0;
    answer = (url) => (++calls === 1 ? Promise.resolve(confirmed(url)) : new Promise((resolve) => { release = () => resolve(confirmed(url)); }));
    choose(fileOf('a.ots', (await stamped(1, ALICE, 1))[0]!), fileOf('b.ots', (await stamped(1, ALICE, 2))[0]!));
    root.querySelector('#upgrade-run')!.dispatch('click');
    await vi.waitFor(() => expect(calls).toBe(2));
    const first = items()[0];
    release();
    await vi.waitFor(() => expect(out().textContent).toContain(t('upgrade.notVerification')));
    expect(items()[0]).toBe(first);
    expect(statuses()).toEqual(['added', 'added']);
    expect(out().textContent).toContain(t('upgrade.done', { n: 2, m: 2 }));
    expect(links()).toHaveLength(3);
  });

  it('keeps appending rows after the language changes in the middle of a run', async () => {
    const held: (() => void)[] = [];
    answer = (url) => new Promise((resolve) => held.push(() => resolve(confirmed(url))));
    const receipts = [...await stamped(1, ALICE, 1), ...await stamped(1, ALICE, 2), ...await stamped(1, ALICE, 3)];
    choose(...receipts.map((r, i) => fileOf(`${i}.ots`, r)));
    root.querySelector('#upgrade-run')!.dispatch('click');
    await vi.waitFor(() => expect(held).toHaveLength(1));
    held[0]!();
    await vi.waitFor(() => expect(held).toHaveLength(2));
    setLang('es');
    view.relabel();
    held[1]!();
    await vi.waitFor(() => expect(held).toHaveLength(3));
    expect(statuses()).toEqual(['added', 'added']);
    expect(out().textContent).toContain(t('upgrade.progress', { n: 3, m: 3 }));
    held[2]!();
    await vi.waitFor(() => expect(out().textContent).toContain(t('upgrade.done', { n: 3, m: 3 })));
    expect(statuses()).toEqual(['added', 'added', 'added']);
  });

  it('discards results when other receipts are chosen, and refuses more than 50', async () => {
    const [a, b] = await stamped(2);
    choose(fileOf('a.ots', a!), fileOf('b.ots', b!));
    await run();
    choose(...Array.from({ length: 51 }, (_, i) => fileOf(`${i}.ots`, a!)));
    expect(out().textContent).toBe('');
    expect(root.textContent).toContain(t('upgrade.tooMany', { max: 50 }));
    expect(root.querySelector('#upgrade-run')!.disabled).toBe(true);
  });

  it('relabels finished results without new requests or new download handles', async () => {
    const [a, b] = await stamped(2);
    choose(fileOf('a.ots', a!), fileOf('b.ots', b!));
    await run();
    const hrefs = links().map((a) => a.getAttribute('href'));
    setLang('es');
    view.relabel();
    expect(out().textContent).toContain(t('upgrade.status.added'));
    expect(out().textContent).toContain(t('upgrade.notVerification'));
    expect(links().map((a) => a.getAttribute('href'))).toEqual(hrefs);
    expect(requests).toHaveLength(1);
  });
});

describe('a calendar that was not asked', () => {
  afterEach(() => restoreDefaults());
  const single = async (bytes: Uint8Array): Promise<string> => {
    choose(fileOf('a.ots', bytes));
    root.querySelector('#upgrade-run')!.dispatch('click');
    await vi.waitFor(() => expect(out().querySelector('.notice')).not.toBeNull());
    return out().textContent;
  };
  const pendingAt = (uri: string): Uint8Array => {
    const digest = sha256(Uint8Array.of(9));
    return serializeProof({ digest, root: { msg: digest, children: [], attestations: [{ kind: 'pending', uri }] } });
  };

  it('says that a built-in calendar is switched off in Settings, for one receipt', async () => {
    const [a] = await stamped(1);
    settings.calendars.delete(ALICE);
    const text = await single(a!);
    expect(requests).toHaveLength(0);
    expect(text).toContain(t('upgrade.status.off'));
    expect(text).toContain(t('upgrade.switchedOff', { hosts: ALICE }));
    expect(text).not.toContain(t('upgrade.stillPending'));
    expect(text).not.toContain(t('upgrade.unknownCalendar', { hosts: ALICE }));
  });

  it('says on each row whether a calendar is switched off or unknown', async () => {
    const [a] = await stamped(1);
    const [b] = await stamped(1, BOB, 5);
    settings.calendars.delete(ALICE);
    choose(fileOf('off.ots', a!), fileOf('elsewhere.ots', pendingAt('https://calendar.example.org')), fileOf('bob.ots', b!));
    await run();
    expect(statuses()).toEqual(['off', 'unknown', 'added']);
    expect(items()[0]!.textContent).toContain(t('upgrade.switchedOff', { hosts: ALICE }));
    expect(items()[0]!.textContent).not.toContain(t('upgrade.unknownCalendar', { hosts: ALICE }));
    expect(items()[1]!.textContent).not.toContain('Settings');
  });

  it('does not say "not confirmed yet" for a receipt that only names unknown calendars', async () => {
    const text = await single(pendingAt('https://calendar.example.org'));
    expect(requests).toHaveLength(0);
    expect(text).toContain(t('upgrade.status.unknown'));
    expect(text).not.toContain(t('upgrade.stillPending'));
  });

  it('still says "not confirmed yet" when a calendar was asked', async () => {
    answer = async () => pendingReply();
    settings.calendars.delete(BOB);
    const digest = sha256(Uint8Array.of(9));
    const both = serializeProof({ digest, root: { msg: digest, children: [], attestations: [ALICE, BOB].map((uri) => ({ kind: 'pending' as const, uri })) } });
    const text = await single(both);
    expect(text).toContain(t('upgrade.stillPending'));
    expect(text).toContain(t('upgrade.switchedOff', { hosts: BOB }));
  });

  it.each([['switched off', BOB], ['unknown', 'https://calendar.example.org']])('gives a row the answer of the calendar that was asked, not the %s one', async (_kind, skipped) => {
    answer = async () => pendingReply();
    settings.calendars.delete(BOB);
    const digest = sha256(Uint8Array.of(9));
    const both = serializeProof({ digest, root: { msg: digest, children: [], attestations: [ALICE, skipped].map((uri) => ({ kind: 'pending' as const, uri })) } });
    choose(fileOf('a.ots', both), fileOf('b.ots', both));
    await run();
    expect(statuses()).toEqual(['pending', 'pending']);
    expect(items()[0]!.textContent).toContain(skipped);
  });
});
