// Upgrading a whole stamp batch in the Verify view: one shared session, per-receipt results, one ZIP.
// The real upgrade() runs against a fake fetch, so no request leaves the test.
import { sha256 } from '@noble/hashes/sha2.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromHex } from '../../src/core/bytes';
import { stampBatch } from '../../src/core/ots/calendar';
import { serializeTree } from '../../src/core/ots/codec';
import { LIVENESS_CANARIES } from '../../src/core/ots/liveness';
import type { TsNode } from '../../src/core/ots/types';
import { revokeAll } from '../../src/ui/download';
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
    const broken = { name: 'gone.ots', size: 10, arrayBuffer: async () => { throw new Error('/home/x/secret'); } };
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
