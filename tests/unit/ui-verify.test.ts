import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLang, t } from '../../src/ui/strings';
import { mountVerify, renderReport } from '../../src/ui/views/verify';
import { doc, FElement, installFakeDom } from './ui-fake-dom';
import type { VerifyReport } from '../../src/core/ots/verify';

let restore: () => void;
beforeEach(() => { restore = installFakeDom(); });
afterEach(() => { restore(); setLang('en'); });

const HEX = 'ab'.repeat(32);
const verified = { state: 'VERIFIED', bitcoin: { height: 1, blockTimeUtc: '2020-01-01T00:00:00Z', sourcesAgreeing: ['a', 'b'] } } as unknown as VerifyReport;

describe('share-link result wording never claims a file was checked', () => {
  for (const lang of ['en', 'es'] as const) {
    it(`${lang}: VERIFIED from a link speaks about the fingerprint, not "this file"`, () => {
      setLang(lang);
      const text = (renderReport(verified, HEX, true) as unknown as FElement).textContent;
      expect(text).not.toMatch(/This file existed|Este archivo existía/);
      const file = (renderReport(verified, HEX, false) as unknown as FElement).textContent;
      expect(file).toMatch(/This file existed|Este archivo existía/);
    });
  }
});

describe('link fingerprint and chosen file are mutually exclusive', () => {
  it('choosing a file drops the link fingerprint, and a new link drops the file', () => {
    const root = doc.createElement('section');
    doc.body.appendChild(root);
    const view = mountVerify(root as never);
    view.setPrefill(HEX);
    expect(root.querySelector('.notice')).not.toBeNull();
    const input = root.querySelector('#verify-file')!;
    input.files = [{ name: 'f.txt', size: 1 }];
    input.dispatch('change');
    expect(root.querySelector('.notice')).toBeNull();
    expect(root.textContent).toContain('f.txt');
    view.setPrefill(HEX);
    expect(root.querySelector('.notice')).not.toBeNull();
    expect(root.textContent).not.toContain('f.txt');
  });
});

describe('a damaged share link is said, not dropped', () => {
  it('shows one notice above the file input until a file is chosen or a valid link arrives', () => {
    const root = doc.createElement('section');
    doc.body.appendChild(root);
    const view = mountVerify(root as never);
    const notices = (): number => root.all().filter((n) => n.textContent === t('verify.badLink') && n.classList.contains('notice')).length;
    view.setPrefill(null, true);
    expect(notices()).toBe(1);
    const inputs = root.querySelector('.inputs')!.all();
    expect(inputs.findIndex((n) => n.textContent === t('verify.badLink'))).toBeLessThan(inputs.findIndex((n) => n.getAttribute('id') === 'verify-file'));
    setLang('es');
    view.relabel();
    expect(notices()).toBe(1);
    setLang('en');
    view.relabel();
    const input = root.querySelector('#verify-file')!;
    input.files = [{ name: 'f.txt', size: 1 }];
    input.dispatch('change');
    expect(notices()).toBe(0);
    view.setPrefill(null, true);
    view.setPrefill(HEX);
    expect(notices()).toBe(0);
    expect(root.textContent).toContain(t('verify.prefilled'));
  });
});

describe('a pending calendar this app never contacts is marked (SPEC 6)', () => {
  const BUILT_IN = 'https://alice.btc.calendar.opentimestamps.org';
  const OTHER = 'https://calendar.example.org';
  const pending = (...pendingCalendars: string[]): VerifyReport => ({ state: 'PENDING', detail: 'pending', pendingCalendars });
  const text = (r: VerifyReport, fromLink: boolean): string => (renderReport(r, HEX, fromLink) as unknown as FElement).textContent;
  for (const lang of ['en', 'es'] as const) {
    it(`${lang}: marks it and drops the Upgrade later advice only when every calendar is unknown`, () => {
      setLang(lang);
      for (const fromLink of [false, true]) {
        const usual = t(fromLink ? 'verify.link.PENDING' : 'verify.body.PENDING');
        const elsewhere = t(fromLink ? 'verify.link.PENDING.unknown' : 'verify.body.PENDING.unknown');
        const all = text(pending(OTHER), fromLink);
        expect(all).toContain(t('verify.d.unknownCalendar', { url: OTHER }));
        expect(all).toContain(elsewhere);
        expect(all).not.toContain(usual);
        const mixed = text(pending(BUILT_IN, OTHER), fromLink);
        expect(mixed).toContain(`${BUILT_IN}, ${t('verify.d.unknownCalendar', { url: OTHER })}`);
        expect(mixed).toContain(usual);
        expect(text(pending(BUILT_IN), fromLink)).not.toContain(t('verify.d.unknownCalendar', { url: BUILT_IN }));
      }
      expect(text(pending(OTHER), true)).not.toContain('pending');
    });
  }
});
