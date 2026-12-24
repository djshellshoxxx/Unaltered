// The offline header check in the Verify view (ADR-017). Any network use fails the test.
import { sha256 } from '@noble/hashes/sha2.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toHex } from '../../src/core/bytes';
import { serializeProof } from '../../src/core/ots/codec';
import { checkTrustedHeader } from '../../src/core/ots/trusted-header';
import { setLiveRegion } from '../../src/ui/dom';
import { setLang, t, TABLES, type StringKey } from '../../src/ui/strings';
import { mountVerify, type VerifyView } from '../../src/ui/views/verify';
import { makeHeader } from '../helpers/chain';
import { doc, type FElement, installFakeDom } from './ui-fake-dom';

const original = new TextEncoder().encode('offline panel file');
const digest = sha256(original);
const header = makeHeader(digest);
const other = makeHeader(new Uint8Array(32));
const receipt = serializeProof({ digest, root: { msg: digest, children: [], attestations: [{ kind: 'bitcoin', height: 42 }] } });
const pending = serializeProof({ digest, root: { msg: digest, children: [], attestations: [{ kind: 'pending', uri: 'https://alice.btc.calendar.opentimestamps.org' }] } });
const good = { height: '42', hash: header.hashHex, header: toHex(header.raw) };

let restore: () => void;
let root: FElement;
let view: VerifyView;
let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  setLang('en');
  restore = installFakeDom();
  root = doc.createElement('section');
  doc.body.appendChild(root);
  view = mountVerify(root as never);
  fetchSpy = vi.fn(() => { throw new Error('network forbidden'); });
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  restore();
  setLang('en');
  vi.unstubAllGlobals();
});

const q = (sel: string): FElement => root.querySelector(sel)!;
function pick(id: string, name: string, bytes: Uint8Array | string): void {
  const input = q(`#${id}`);
  input.files = [new File([bytes as BlobPart], name)];
  input.dispatch('change');
}
function type(values: Partial<typeof good>): void {
  const radio = q('#offline-source-manual');
  radio.dispatch('change');
  for (const [k, v] of Object.entries({ ...good, ...values })) {
    const input = q(`#offline-${k}`);
    input.value = v;
    input.dispatch('input');
  }
}
async function check(): Promise<string> {
  q('#offline-run').dispatch('click');
  await vi.waitFor(() => expect(q('.offline-card')).toBeTruthy());
  return q('.offline-card').getAttribute('data-state')!;
}
async function manual(values: Partial<typeof good> = {}, file: Uint8Array = original, ots = receipt): Promise<string> {
  pick('offline-file', 'a.txt', file);
  pick('offline-receipt', 'a.txt.ots', ots);
  type(values);
  return check();
}
// The complete shape the app writes, so these cases hold for any strict reader of the report.
const report = (bitcoin: object, status = 'VERIFIED'): string =>
  JSON.stringify({ format: 'UNALTERED-VERIFICATION-REPORT/1', fileSha256: toHex(digest), digestSource: 'file', status, bitcoin });
const saved = {
  height: 42, blockHash: header.hashHex, headerHex: toHex(header.raw),
  blockTimeUtc: new Date(checkTrustedHeader({ height: 42, hashHex: header.hashHex, raw: header.raw }).time * 1000).toISOString().replace('.000Z', 'Z'),
  sourcesAgreeing: ['a.example', 'b.example'],
};
async function fromReport(text: string): Promise<string> {
  pick('offline-file', 'a.txt', original);
  pick('offline-receipt', 'a.txt.ots', receipt);
  pick('offline-report', 'report.json', text);
  return check();
}

describe('offline header check', () => {
  it('is collapsed until the user opens it', () => {
    expect(q('.offline-check').getAttribute('open')).toBeNull();
    expect(q('#offline-run').disabled).toBe(true);
  });

  it('matches typed header values without the online result, wording or icon', async () => {
    expect(await manual()).toBe('MATCHED_TRUSTED_HEADER');
    const card = q('.offline-card');
    expect(card.querySelector('h3')!.textContent).toBe('Matches the header you supplied');
    expect(card.textContent).toContain(t('offline.trust'));
    expect(card.textContent).toContain(t('offline.trustReport'));
    expect(card.textContent).not.toContain('✔');
    expect(card.textContent).not.toMatch(/\bverified\b/i);
    expect(root.querySelector('.result-VERIFIED')).toBeNull();
  });

  it('matches the header in a saved verification report', async () => {
    expect(await fromReport(report(saved))).toBe('MATCHED_TRUSTED_HEADER');
  });

  it.each([
    ['a different file', () => manual({}, new TextEncoder().encode('other')), 'NO_MATCH_FILE'],
    ['a wrong height', () => manual({ height: '43' }), 'MISSING_HEADER'],
    ['an altered header', () => manual({ header: good.header.slice(0, -2) + 'ff' }), 'INVALID_HEADER'],
    ['a header with the wrong hash', () => manual({ hash: other.hashHex }), 'INVALID_HEADER'],
    ['another block', () => manual({ hash: other.hashHex, header: toHex(other.raw) }), 'NO_MATCH_HEADER'],
    ['a short header', () => manual({ header: 'abcd' }), 'INVALID_HEADER'],
    ['a pending receipt', () => manual({}, original, pending), 'PENDING'],
    ['a damaged receipt', () => manual({}, original, receipt.slice(0, -1)), 'INVALID_PROOF'],
    ['a report with a changed header', () => fromReport(report({ ...saved, headerHex: toHex(other.raw) })), 'INVALID_HEADER'],
    ['a report with a changed height', () => fromReport(report({ ...saved, height: 41 })), 'MISSING_HEADER'],
    ['a report that was not verified', () => fromReport(report(saved, 'PENDING')), 'INVALID_HEADER'],
    ['a report without a header', () => fromReport(report({ height: 42, blockHash: header.hashHex })), 'INVALID_HEADER'],
    ['text that is not a report', () => fromReport('not json'), 'INVALID_HEADER'],
  ])('does not match %s', async (_name, act, state) => {
    expect(await act()).toBe(state);
    const card = q('.offline-card');
    expect(card.textContent).not.toContain(t('offline.state.MATCHED_TRUSTED_HEADER'));
    expect(card.textContent).not.toContain('✔');
  });

  it('words all seven states in both languages', () => {
    const states = ['MATCHED_TRUSTED_HEADER', 'PENDING', 'NO_MATCH_FILE', 'INVALID_PROOF', 'INVALID_HEADER', 'MISSING_HEADER', 'NO_MATCH_HEADER'];
    for (const s of states) {
      for (const key of [`offline.state.${s}`, `offline.body.${s}`] as StringKey[]) {
        expect(TABLES.en[key]).toBeTruthy();
        expect(TABLES.es[key]).toBeTruthy();
        expect(TABLES.es[key]).not.toBe(TABLES.en[key]);
      }
    }
  });

  /** A receipt whose bytes are only released by the test, to act while a check is running. */
  async function startHeldCheck(): Promise<() => Promise<void>> {
    let release!: () => void;
    let reading = false;
    pick('offline-file', 'a.txt', original);
    const input = q('#offline-receipt');
    input.files = [{ name: 'a.txt.ots', size: receipt.length, arrayBuffer: () => new Promise((resolve) => { reading = true; release = () => resolve(receipt.slice().buffer); }) }];
    input.dispatch('change');
    type({});
    q('#offline-run').dispatch('click');
    await vi.waitFor(() => expect(reading).toBe(true));
    return async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
  }

  it('shows nothing for a check whose receipt was replaced while it ran', async () => {
    const finishLate = await startHeldCheck();
    pick('offline-receipt', 'b.ots', pending);
    await finishLate();
    expect(root.querySelector('.offline-card')).toBeNull();
    expect(q('.offline-result').textContent).toBe('');
  });

  it('shows nothing for a cancelled check', async () => {
    const finishLate = await startHeldCheck();
    q('#offline-cancel').dispatch('click');
    await finishLate();
    expect(root.querySelector('.offline-card')).toBeNull();
    expect(q('#offline-run').disabled).toBe(false);
  });

  it('does not announce a result over another view', async () => {
    const live = doc.createElement('div');
    doc.body.appendChild(live);
    setLiveRegion(live as never);
    try {
      const finishLate = await startHeldCheck();
      Object.assign(root, { hidden: true });
      live.textContent = 'Current view status';
      await finishLate();
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(root.querySelector('.offline-card')).not.toBeNull();
      expect(live.textContent).toBe('Current view status');
    } finally {
      setLiveRegion(null as never);
    }
  });

  it('relabels the retained result and clears it when an input changes', async () => {
    await manual();
    setLang('es');
    view.relabel();
    expect(q('.offline-card').textContent).toContain(t('offline.state.MATCHED_TRUSTED_HEADER'));
    expect(q('#offline-height').value).toBe('42');
    pick('offline-receipt', 'b.ots', pending);
    expect(root.querySelector('.offline-card')).toBeNull();
  });
});
