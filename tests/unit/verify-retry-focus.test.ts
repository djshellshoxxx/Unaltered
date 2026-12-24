import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashBlob } from '../../src/core/hash/hasher';
import { verify, type VerifyReport } from '../../src/core/ots/verify';
import { mountVerify } from '../../src/ui/views/verify';
import { setLang, t } from '../../src/ui/strings';
import { doc, type FElement, installFakeDom } from './ui-fake-dom';

vi.mock('../../src/core/hash/hasher', () => ({ hashBlob: vi.fn() }));
vi.mock('../../src/core/ots/verify', () => ({ verify: vi.fn() }));
vi.mock('../../src/ui/archival-certificate', () => ({
  archivalCertificateControls: () => ({ root: document.createElement('div'), dispose() {}, relabel() {} }),
}));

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

describe('single retry focus', () => {
  const single = (): FElement => root.querySelector('.verify-result')!;
  async function unreachable(): Promise<void> {
    vi.mocked(verify).mockResolvedValueOnce(UNREACHABLE);
    select('verify-file', ['big.bin']);
    select('verify-receipt', ['big.bin.ots']);
    click('.actions', t('verify.check'));
    await vi.waitFor(() => expect(single().textContent).toContain(t('verify.tryAgain')));
  }
  function retry(): { resolve: (r: VerifyReport) => void; reject: (e: Error) => void } {
    const held = { resolve: (_: VerifyReport): void => {}, reject: (_: Error): void => {} };
    vi.mocked(verify).mockReturnValueOnce(new Promise((resolve, reject) => { held.resolve = resolve; held.reject = reject; }));
    button('.verify-result', t('verify.tryAgain')).focus();
    click('.verify-result', t('verify.tryAgain'));
    return held;
  }

  it('holds focus on the result area while retrying, then moves to the result', async () => {
    await unreachable();
    const held = retry();
    expect(doc.activeElement).toBe(single());
    await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(2));
    held.resolve(PENDING);
    await vi.waitFor(() => expect(doc.activeElement?.tagName).toBe('H3'));
  });

  it('leaves focus alone when the user has moved on', async () => {
    await unreachable();
    const held = retry();
    await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(2));
    const elsewhere = root.querySelector('#batch-files')!;
    elsewhere.focus();
    held.resolve(PENDING);
    await vi.waitFor(() => expect(single().textContent).toContain(t('verify.state.PENDING')));
    expect(doc.activeElement).toBe(elsewhere);
  });

  it('moves focus to the error when the retry fails', async () => {
    await unreachable();
    const held = retry();
    await vi.waitFor(() => expect(verify).toHaveBeenCalledTimes(2));
    held.reject(new Error('broken'));
    await vi.waitFor(() => expect(doc.activeElement?.classList.contains('error')).toBe(true));
  });
});
