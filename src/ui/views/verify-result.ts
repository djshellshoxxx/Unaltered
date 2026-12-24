// Shared presentation of one verification verdict: single and batch results use the same titles, icons and wording.
import { createVerificationReportJson } from '../../core/reports/verification';
import { groupHex } from '../../core/bytes';
import { UnalteredError } from '../../core/errors';
import { isBuiltInCalendar } from '../../core/ots/calendar';
import { LIMITS } from '../../core/ots/types';
import type { VerifyReport, VerifyState } from '../../core/ots/verify';
import { coreText } from '../core-text';
import { el } from '../dom';
import { downloadLink } from '../download';
import { t, type StringKey } from '../strings';
import { localNodeInstructions } from './about';

export const ICON: Record<VerifyState, string> = { VERIFIED: '✔', PENDING: '⏳', NO_MATCH_FILE: '✖', INVALID_PROOF: '✖', SOURCES_DISAGREE: '⚠', UNREACHABLE: '⚠' };
export const TITLE: Record<VerifyState, StringKey> = {
  VERIFIED: 'verify.state.VERIFIED',
  PENDING: 'verify.state.PENDING',
  NO_MATCH_FILE: 'verify.state.NO_MATCH_FILE',
  INVALID_PROOF: 'verify.state.INVALID_PROOF',
  SOURCES_DISAGREE: 'verify.state.SOURCES_DISAGREE',
  UNREACHABLE: 'verify.state.UNREACHABLE',
};
export const BODY: Record<VerifyState, StringKey> = {
  VERIFIED: 'verify.body.VERIFIED',
  PENDING: 'verify.body.PENDING',
  NO_MATCH_FILE: 'verify.body.NO_MATCH_FILE',
  INVALID_PROOF: 'verify.body.INVALID_PROOF',
  SOURCES_DISAGREE: 'verify.body.SOURCES_DISAGREE',
  UNREACHABLE: 'verify.body.UNREACHABLE',
};

// A share-link check hashes no file, so wording that speaks about "this file" would overstate the result.
const LINK_TITLE: Partial<Record<VerifyState, StringKey>> = { NO_MATCH_FILE: 'verify.state.link.NO_MATCH_FILE' };
const LINK_BODY: Partial<Record<VerifyState, StringKey>> = {
  VERIFIED: 'verify.link.VERIFIED',
  PENDING: 'verify.link.PENDING',
  NO_MATCH_FILE: 'verify.link.NO_MATCH_FILE',
};

export function checkReceiptSize(file: File): void {
  if (file.size > LIMITS.maxInputBytes) throw new UnalteredError('PROOF_TOO_LARGE', 'The receipt file is too large.');
}

export function reportTitleKey(state: VerifyState, fromLink: boolean): StringKey {
  return (fromLink ? LINK_TITLE[state] : undefined) ?? TITLE[state];
}

/** SPEC section 6: a pending calendar that this app never contacts is shown as unknown. */
export function calendarList(uris: readonly string[]): string {
  return uris.map((url) => (isBuiltInCalendar(url) ? url : t('verify.d.unknownCalendar', { url }))).join(', ');
}

export function bodyKey(r: VerifyReport, fromLink: boolean): StringKey {
  const pending = r.state === 'PENDING' ? r.pendingCalendars : undefined;
  // "Upgrade later" cannot help when this app contacts none of the receipt's calendars.
  if (pending?.length && !pending.some(isBuiltInCalendar)) return fromLink ? 'verify.link.PENDING.unknown' : 'verify.body.PENDING.unknown';
  return (fromLink ? LINK_BODY[r.state] : undefined) ?? BODY[r.state];
}

export function renderReport(r: VerifyReport, hex: string, fromLink: boolean, owner?: object): HTMLElement {
  const title = reportTitleKey(r.state, fromLink);
  const linkBody = fromLink && LINK_BODY[r.state] !== undefined;
  const detailRows: Node[] = [
    el('dt', {}, t('verify.d.fingerprint')),
    el('dd', {}, el('code', { class: 'digest' }, groupHex(hex)), fromLink ? el('span', { class: 'muted' }, ` ${t('verify.d.fromLink')}`) : null),
  ];
  if (r.bitcoin) {
    detailRows.push(
      el('dt', {}, t('verify.d.block')),
      el('dd', {}, String(r.bitcoin.height)),
      el('dt', {}, t('verify.d.blockHash')),
      el('dd', {}, el('code', { class: 'digest' }, r.bitcoin.blockHash)),
      el('dt', {}, t('verify.d.time')),
      el('dd', {}, t(fromLink ? 'verify.d.noLater.link' : 'verify.d.noLater', { time: r.bitcoin.blockTimeUtc })),
      el('dt', {}, t('verify.d.sources')),
      el('dd', {}, r.bitcoin.sourcesAgreeing.join(', ')),
    );
  }
  if (r.pendingCalendars && r.pendingCalendars.length > 0) {
    detailRows.push(el('dt', {}, t('verify.d.calendars')), el('dd', {}, calendarList(r.pendingCalendars)));
  }
  const card = el(
    'div',
    { class: `result result-${r.state}`, role: 'status' },
    el('div', { class: 'result-head' }, el('span', { class: 'icon', 'aria-hidden': 'true' }, ICON[r.state]), el('h3', {}, t(title))),
    el('p', {}, t(bodyKey(r, fromLink))),
    // The core detail describes a file; the link-specific body replaces it.
    r.state !== 'VERIFIED' && !linkBody && r.detail ? el('p', { class: 'muted' }, coreText(r.detail)) : null,
    failedSources(r),
    disagreeingSources(r),
    el('dl', { class: 'details' }, ...detailRows),
  );
  if (r.state === 'VERIFIED') {
    card.appendChild(
      el(
        'div',
        { class: 'notice trust' },
        el('p', {}, el('strong', {}, t('verify.trust.title')), ' ', t('verify.trust.l1')),
        el('p', {}, t('verify.trust.l2')),
        el('p', { class: 'muted' }, t('verify.trust.timeCaveat')),
        localNodeInstructions(),
      ),
    );
  }
  if (r.state === 'PENDING') card.appendChild(el('p', { class: 'notice pending' }, t('copy.pendingNotProof')));
  card.appendChild(downloadLink(t('verify.downloadReport'), 'unaltered-verification-report.json',
    new Blob([createVerificationReportJson(hex, r, fromLink ? 'share-link' : 'file')], { type: 'application/json' }),
    'application/json', undefined, owner ? { owner, key: 'verification-report' } : undefined));
  return card;
}

/** Hosts that did not answer, when the core reports them. */
export function failedSources(r: VerifyReport): HTMLElement | null {
  const failed = r.sourcesFailed;
  if (!failed || failed.length === 0) return null;
  return el('p', { class: 'muted sources-failed' }, t('verify.sourcesFailed', { hosts: failed.join(', ') }));
}

/** Which explorers reported which block, so a disagreement can be looked into. */
export function disagreeingSources(r: VerifyReport): HTMLElement | null {
  const groups = r.sourcesDisagreeing;
  if (!groups || groups.length === 0) return null;
  return el('ul', { class: 'muted sources-disagreeing' }, ...groups.map((g) =>
    el('li', { class: 'wrap' }, t('verify.sourceReported', { hosts: g.hosts.join(', '), hash: g.blockHash }))));
}
