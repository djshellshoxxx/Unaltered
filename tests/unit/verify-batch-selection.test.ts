import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashBlob } from '../../src/core/hash/hasher';
import { LIMITS } from '../../src/core/ots/types';
import { verify, type VerifyReport } from '../../src/core/ots/verify';
import { planEvidencePairs } from '../../src/core/reports/batch-pair';
import { mountVerify } from '../../src/ui/views/verify';
import { setLang, t } from '../../src/ui/strings';
import { doc, type FElement, installFakeDom } from './ui-fake-dom';

vi.mock('../../src/core/hash/hasher', () => ({ hashBlob: vi.fn() }));
vi.mock('../../src/core/ots/verify', () => ({ verify: vi.fn() }));
vi.mock('../../src/ui/archival-certificate', () => ({
  archivalCertificateControls: () => ({ root: document.createElement('div'), dispose() {}, relabel() {} }),
}));

const VERIFIED: VerifyReport = { state: 'VERIFIED', detail: 'verified', bitcoin: {
  height: 1, blockHash: '1'.repeat(64), blockTimeUtc: '2020-01-01T00:00:00Z', sourcesAgreeing: ['x', 'y'],
} };
const UNREACHABLE: VerifyReport = { state: 'UNREACHABLE', detail: 'down' };
const PENDING: VerifyReport = { state: 'PENDING', detail: 'pending' };

let restore: () => void;
let root: FElement;
beforeEach(() => {
  setLang('en');
  restore = installFakeDom();
  root = doc.createElement('section');
  doc.body.appendChild(root);
  mountVerify(root as never);
  vi.mocked(hashBlob).mockResolvedValue({ digest: new Uint8Array(32), hex: '0'.repeat(64), bytes: 3 });
  vi.mocked(verify).mockResolvedValue(PENDING);
});
afterEach(() => { vi.mocked(hashBlob).mockReset(); vi.mocked(verify).mockReset(); restore(); setLang('en'); });

function select(id: string, names: string[]): void {
  const picker = root.querySelector(`#${id}`)!;
  picker.files = names.map((name) => new File(['abc'], name));
  picker.dispatch('change');
}
function button(scope: string, label: string): FElement {
  const found = root.querySelector(scope)!.all().find((n) => n.tagName === 'BUTTON' && n.textContent === label);
  expect(found, label).toBeTruthy();
  return found!;
}
const click = (scope: string, label: string): void => button(scope, label).dispatch('click');
const batch = (): FElement => root.querySelector('.batch-results')!;
const picked = (): string => root.querySelector('.batch-verify')!.textContent;
const items = (): FElement[] => batch().all().filter((n) => n.tagName === 'LI' && n.classList.contains('result'));
const selected = (files: number, receipts: number): string => t('batch.selected', { files, receipts });
// The trust notice has links of its own, so wait for the download itself.
const finished = (): Promise<void> => vi.waitFor(() => expect(batch().all().some((n) => n.getAttribute('download'))).toBe(true));

describe('batch selection', () => {
  const originals = ['a.txt', 'notes.ots'];
  const receipts = ['a.txt.ots', 'notes.ots.ots'];
  it.each(['files first', 'receipts first'])('keeps a .ots original chosen in its own input (%s)', async (order) => {
    const steps = [() => select('batch-files', originals), () => select('batch-receipts', receipts)];
    for (const step of order === 'files first' ? steps : steps.reverse()) step();
    expect(picked()).toContain(selected(2, 2));
    click('.batch-verify', t('batch.run'));
    await finished();
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('does not drop the chosen originals for a stray file among the receipts', () => {
    select('batch-files', ['a.txt', 'b.txt']);
    select('batch-receipts', ['a.txt.ots', 'b.txt.ots', '.DS_Store']);
    expect(picked()).toContain(selected(2, 3));
    click('.batch-verify', t('batch.run'));
    expect(batch().textContent).toContain(t('batch.problem.unused', { name: '.DS_Store' }));
    expect(batch().textContent).not.toContain('a.txt');
  });

  it('lets a new complete mixed selection replace the previous one', () => {
    select('batch-files', ['a.txt', 'a.txt.ots']);
    select('batch-files', ['c.txt', 'd.txt', 'c.txt.ots', 'd.txt.upgraded.ots']);
    expect(picked()).toContain(selected(2, 2));
  });

  it('shortens a long list of pairing problems', () => {
    select('batch-files', ['a.txt']);
    select('batch-receipts', Array.from({ length: 30 }, (_, i) => `r${i}.ots`));
    click('.batch-verify', t('batch.run'));
    const lines = batch().all().filter((n) => n.tagName === 'LI');
    expect(lines).toHaveLength(21);
    expect(lines[20]!.textContent).toBe(t('batch.problem.more', { n: 11 }));
  });

  it('finds duplicates in a very large receipt selection without stalling', () => {
    const many = Array.from({ length: 150_000 }, (_, i) => `r${i}.ots`);
    const start = performance.now();
    expect(planEvidencePairs(['a'], [...many, 'r7.ots']).problems).toEqual([{ kind: 'duplicate', name: 'r7.ots' }]);
    expect(performance.now() - start).toBeLessThan(2000);
  }, 60_000);
});

describe('batch results', () => {
  function choose(): void {
    select('batch-files', ['one.txt', 'two.txt']);
    select('batch-receipts', ['one.txt.ots', 'two.txt.ots']);
  }

  it('states the trust level as soon as a verified result is shown', async () => {
    vi.mocked(verify).mockResolvedValueOnce(VERIFIED).mockReturnValue(new Promise(() => {}));
    choose();
    click('.batch-verify', t('batch.run'));
    await vi.waitFor(() => expect(items()).toHaveLength(1));
    expect(batch().textContent).toContain(t('verify.trust.title'));
    expect(batch().textContent).toContain(t('verify.trust.l1'));
    click('.batch-verify', t('common.cancel'));
    expect(batch().textContent).toContain(t('verify.trust.l1'));
  });

  it('keeps the streamed rows when the run finishes, so they are not announced twice', async () => {
    let release!: (r: VerifyReport) => void;
    vi.mocked(verify).mockResolvedValueOnce(VERIFIED).mockReturnValue(new Promise((resolve) => { release = resolve; }));
    choose();
    click('.batch-verify', t('batch.run'));
    await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(2));
    const first = items()[0]!;
    const trust = batch().querySelector('.trust');
    release(PENDING);
    await finished();
    expect(items()).toHaveLength(2);
    expect(items()[0]).toBe(first);
    expect(batch().querySelector('.trust')).toBe(trust);
  });

  it('leaves an oversized receipt to the core, so the report records the same verdict as the CLI', async () => {
    select('batch-files', ['one.txt']);
    const picker = root.querySelector('#batch-receipts')!;
    picker.files = [new File([new Uint8Array(LIMITS.maxInputBytes * 2)], 'one.txt.ots')];
    picker.dispatch('change');
    click('.batch-verify', t('batch.run'));
    await finished();
    // Read no further than the parser needs to refuse it.
    expect(vi.mocked(verify).mock.calls[0]![1]).toHaveLength(LIMITS.maxInputBytes + 1);
  });

  it('lets long file names wrap', () => {
    // .wrap is the shared overflow-wrap rule; a phone screen must not scroll sideways (NFR-8).
    expect(batch().classList.contains('wrap')).toBe(true);
  });

  it('retries only unreachable items, from the digests already computed', async () => {
    vi.mocked(verify).mockResolvedValueOnce(VERIFIED).mockResolvedValueOnce(UNREACHABLE);
    choose();
    click('.batch-verify', t('batch.run'));
    await finished();
    click('.batch-results', t('verify.tryAgain'));
    expect(doc.activeElement).toBe(batch());
    await vi.waitFor(() => expect(batch().textContent).toContain(t('batch.summary', { verified: 1, pending: 1, notVerified: 0 })));
    expect(hashBlob).toHaveBeenCalledTimes(2);
    expect(verify).toHaveBeenCalledTimes(3);
    expect(batch().all().some((n) => n.textContent === t('verify.tryAgain'))).toBe(false);
  });

  it('returns to the finished results when a retry is cancelled', async () => {
    vi.mocked(verify).mockResolvedValueOnce(UNREACHABLE).mockResolvedValueOnce(VERIFIED).mockReturnValue(new Promise(() => {}));
    choose();
    click('.batch-verify', t('batch.run'));
    await finished();
    click('.batch-results', t('verify.tryAgain'));
    await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(3));
    click('.batch-verify', t('common.cancel'));
    expect(items()).toHaveLength(2);
    expect(batch().textContent).toContain(t('batch.summary', { verified: 1, pending: 0, notVerified: 1 }));
    expect(button('.batch-results', t('verify.tryAgain'))).toBeTruthy();
  });
});

describe('batch results mark calendars this app never contacts', () => {
  it('marks them and replaces the Upgrade later advice', async () => {
    const other = 'https://calendar.example.org';
    vi.mocked(verify).mockResolvedValue({ state: 'PENDING', detail: 'pending', pendingCalendars: [other] });
    select('batch-files', ['one.txt']);
    select('batch-receipts', ['one.txt.ots']);
    click('.batch-verify', t('batch.run'));
    await finished();
    expect(items()[0]!.textContent).toContain(t('verify.d.unknownCalendar', { url: other }));
    expect(items()[0]!.textContent).toContain(t('verify.body.PENDING.unknown'));
    expect(items()[0]!.textContent).not.toContain(t('verify.body.PENDING'));
  });
});
