import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashBlob, type HashOptions } from '../../src/core/hash/hasher';
import { verify } from '../../src/core/ots/verify';
import { mountVerify, type VerifyView } from '../../src/ui/views/verify';
import { setLang, t } from '../../src/ui/strings';
import { doc, type FElement, installFakeDom } from './ui-fake-dom';

vi.mock('../../src/core/hash/hasher', () => ({ hashBlob: vi.fn() }));
vi.mock('../../src/core/ots/verify', () => ({ verify: vi.fn() }));
// The certificate panel needs DOM features the stand-in does not have; it is not under test here.
vi.mock('../../src/ui/archival-certificate', () => ({
  archivalCertificateControls: () => ({ root: document.createElement('div'), dispose() {}, relabel() {} }),
}));

let restore: () => void;
let root: FElement;
let view: VerifyView;
beforeEach(() => {
  setLang('en');
  restore = installFakeDom();
  root = doc.createElement('section');
  doc.body.appendChild(root);
  view = mountVerify(root as never);
  vi.mocked(hashBlob).mockResolvedValue({ digest: new Uint8Array(32), hex: '0'.repeat(64), bytes: 3 });
  vi.mocked(verify).mockResolvedValue({ state: 'PENDING', detail: 'pending' });
});
afterEach(() => { vi.clearAllMocks(); vi.mocked(hashBlob).mockReset(); vi.mocked(verify).mockReset(); restore(); setLang('en'); });

function select(id: string, files: File[]): void {
  const picker = root.querySelector(`#${id}`)!;
  picker.files = files;
  picker.dispatch('change');
}
function click(scope: string, label: string): void {
  const found = root.querySelector(scope)!.all().find((n) => n.tagName === 'BUTTON' && n.textContent === label);
  expect(found, label).toBeTruthy();
  found!.dispatch('click');
}
const single = (): FElement => root.querySelector('.verify-result')!;
const batch = (): FElement => root.querySelector('.batch-results')!;
const file = (name: string): File => new File(['abc'], name);

/** A hashBlob that stays pending until released, exposing its progress callback. */
function heldHash(): { progress: (done: number) => void; finish: () => void } {
  const held = { progress: (_: number): void => {}, finish: (): void => {} };
  vi.mocked(hashBlob).mockImplementationOnce((_blob: Blob, opts?: HashOptions) => new Promise((resolve) => {
    held.progress = (done) => opts!.onProgress!(done);
    held.finish = () => resolve({ digest: new Uint8Array(32), hex: '0'.repeat(64), bytes: 3 });
  }));
  return held;
}

describe('single verification progress and retry', () => {
  function choose(): void {
    select('verify-file', [file('big.bin')]);
    select('verify-receipt', [file('big.bin.ots')]);
  }

  it('moves a labelled bar without changing its text, then shows the sources step', async () => {
    const hash = heldHash();
    vi.mocked(verify).mockReturnValue(new Promise(() => {}));
    choose();
    click('.actions', t('verify.check'));
    await vi.waitFor(() => expect(hashBlob).toHaveBeenCalled());
    const bar = single().querySelector('progress')!;
    const text = single().textContent;
    expect(text).toBe(t('verify.hashing'));
    hash.progress(1.5);
    expect(bar.value).toBe(0.5);
    expect(single().querySelector('progress')).toBe(bar);
    expect(single().textContent).toBe(text);
    hash.finish();
    await vi.waitFor(() => expect(single().textContent).toBe(t('verify.sources')));
  });

  it('retries an unreachable check without hashing again, and lists failed hosts', async () => {
    vi.mocked(verify).mockResolvedValueOnce({ state: 'UNREACHABLE', detail: 'x', sourcesFailed: ['mempool.space'] });
    choose();
    click('.actions', t('verify.check'));
    await vi.waitFor(() => expect(single().textContent).toContain(t('verify.sourcesFailed', { hosts: 'mempool.space' })));
    click('.verify-result', t('verify.tryAgain'));
    await vi.waitFor(() => expect(single().textContent).toContain(t('verify.state.PENDING')));
    expect(hashBlob).toHaveBeenCalledOnce();
    expect(verify).toHaveBeenCalledTimes(2);
    // Check itself always reads the file afresh.
    click('.actions', t('verify.check'));
    await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(3));
    expect(hashBlob).toHaveBeenCalledTimes(2);
  });

  it('says which explorer reported which block when they disagree', async () => {
    const [one, two] = ['0'.repeat(63) + '1', '0'.repeat(63) + '2'];
    vi.mocked(verify).mockResolvedValueOnce({ state: 'SOURCES_DISAGREE', detail: 'x',
      sourcesDisagreeing: [{ hosts: ['mempool.space'], blockHash: one }, { hosts: ['blockstream.info'], blockHash: two }] });
    choose();
    click('.actions', t('verify.check'));
    await vi.waitFor(() => expect(single().textContent).toContain(t('verify.sourceReported', { hosts: 'mempool.space', hash: one })));
    expect(single().textContent).toContain(t('verify.sourceReported', { hosts: 'blockstream.info', hash: two }));
  });
});

describe('batch progress, results and cancellation', () => {
  it('counts items, streams results and keeps them, marked incomplete, after Cancel', async () => {
    select('batch-files', [file('one.txt'), file('two.txt')]);
    select('batch-receipts', [file('two.txt.ots'), file('one.txt.ots')]);
    let second!: ReturnType<typeof heldHash>;
    vi.mocked(verify).mockImplementationOnce(async () => {
      second = heldHash();
      return { state: 'NO_MATCH_FILE', detail: 'different' };
    });
    click('.batch-verify', t('batch.run'));
    await vi.waitFor(() => expect(batch().textContent).toContain(t('batch.current', { n: 2, total: 2, name: 'two.txt' })));
    expect(batch().textContent).toContain(t('verify.state.NO_MATCH_FILE'));
    expect(batch().textContent).not.toContain('NO_MATCH_FILE');
    second.progress(3);
    expect(batch().querySelector('progress')!.value).toBe(1);
    click('.batch-verify', t('common.cancel'));
    second.finish();
    const incomplete = t('batch.incomplete', { done: 1, total: 2 });
    expect(batch().textContent).toContain(incomplete);
    expect(batch().textContent).toContain(t('batch.summary', { verified: 0, pending: 0, notVerified: 1 }));
    expect(batch().querySelector('a')!.getAttribute('download')).toBe('unaltered-batch-report-incomplete.json');
    setLang('es');
    view.relabel();
    expect(batch().textContent).toContain(t('batch.incomplete', { done: 1, total: 2 }));
    expect(batch().textContent).toContain(t('verify.state.NO_MATCH_FILE'));
    expect(batch().textContent).not.toContain('two.txt:');
    expect(verify).toHaveBeenCalledOnce();
  });

  it('says pending is not proof and offers the report when the run finishes', async () => {
    select('batch-files', [file('one.txt'), file('one.txt.ots')]);
    expect(root.querySelector('.batch-verify')!.textContent).toContain(t('batch.selected', { files: 1, receipts: 1 }));
    click('.batch-verify', t('batch.run'));
    await vi.waitFor(() => expect(batch().querySelector('a')).toBeTruthy());
    expect(batch().textContent).toContain(t('copy.pendingNotProof'));
    expect(batch().textContent).toContain(t('batch.summary', { verified: 0, pending: 1, notVerified: 0 }));
    expect(batch().textContent).not.toContain(t('verify.trust.title'));
    expect(batch().querySelector('a')!.getAttribute('download')).toBe('unaltered-batch-report.json');
  });

  it('keeps a lone .ots as an original and keeps a stamped receipt with its own receipt', () => {
    const picked = (): string => root.querySelector('.batch-verify')!.textContent;
    select('batch-files', [file('notes.ots')]);
    expect(picked()).toContain(t('batch.selected', { files: 1, receipts: 0 }));
    select('batch-files', [file('notes.ots'), file('notes.ots.ots')]);
    expect(picked()).toContain(t('batch.selected', { files: 1, receipts: 1 }));
  });
});
