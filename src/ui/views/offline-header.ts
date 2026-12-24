// Offline check against a block header the user already trusts (ADR-017). No request is made, and the result is never
// the online VERIFIED state: chain membership and height are the user's inputs.
import { fromHex, groupHex } from '../../core/bytes';
import { isAbort, safeMessage, UnalteredError } from '../../core/errors';
import { hashBlob } from '../../core/hash/hasher';
import { checkTrustedHeader, verifyWithTrustedHeader, type TrustedHeaderEvidence, type TrustedHeaderReport, type TrustedHeaderState } from '../../core/ots/trusted-header';
import { LIMITS } from '../../core/ots/types';
import { parseSavedHeaderEvidence } from '../../core/reports/verification';
import { coreText } from '../core-text';
import { announce, dropZone, el, formatBytes, setChildren, type Child } from '../dom';
import { focusOn, ignoreRepeat, settleFocus, waitAt } from '../run-focus';
import { t, type StringKey } from '../strings';

// Deliberately none of these is the online check mark.
const ICON: Record<TrustedHeaderState, string> = {
  MATCHED_TRUSTED_HEADER: '≡', PENDING: '⏳', NO_MATCH_FILE: '✖', INVALID_PROOF: '✖',
  INVALID_HEADER: '⚠', MISSING_HEADER: '?', NO_MATCH_HEADER: '✖',
};
/** A saved report is a few KiB; anything far larger is the wrong file. */
const MAX_REPORT_BYTES = 64 * 1024;

type Source = 'report' | 'manual';
type Shown =
  | { kind: 'working' }
  | { kind: 'result'; report: TrustedHeaderReport; hex: string | null }
  | { kind: 'error'; message: string }
  | null;

export interface OfflinePanel {
  root: HTMLElement;
  relabel(): void;
}

function manualEvidence(height: string, hashHex: string, header: string): TrustedHeaderEvidence {
  if (!/^(?:0|[1-9][0-9]{0,9})$/.test(height) || !/^[0-9a-fA-F]{160}$/.test(header)) {
    throw new UnalteredError('SOURCE_INVALID', 'Invalid trusted header evidence.');
  }
  return { height: Number(height), hashHex, raw: fromHex(header.toLowerCase()) };
}

/** `owner` is the view holding the panel: a result is not announced once the user has left it. */
export function createOfflinePanel(owner: HTMLElement): OfflinePanel {
  let file: File | null = null;
  let receipt: File | null = null;
  let saved: File | null = null;
  let source: Source = 'report';
  const typed = { height: '', hash: '', header: '' };
  let shown: Shown = null;
  let generation = 0;
  let abort: AbortController | null = null;

  const summary = el('summary', {});
  const intro = el('p', {});
  const inputs = el('div', { class: 'inputs' });
  const actions = el('div', { class: 'actions' });
  const out = el('div', { class: 'offline-result', 'aria-live': 'polite' });
  const root = el('details', { class: 'essential-guide offline-check' }, summary, intro, inputs, actions, out);

  function show(next: Shown): void {
    shown = next;
    setChildren(out, ...render(next));
  }

  // Any change of input retires the running check and whatever it showed.
  function reset(): void {
    generation++;
    abort?.abort();
    abort = null;
    show(null);
    renderActions();
  }

  const picked = (f: File | null): Child => (f ? el('p', { class: 'picked' }, `${f.name} · ${formatBytes(f.size)}`) : null);

  function field(id: string, key: StringKey, name: keyof typeof typed): HTMLElement {
    const input = el('input', { type: 'text', id, class: 'offline-field', autocomplete: 'off', spellcheck: 'false', value: typed[name],
      oninput: () => { typed[name] = input.value; reset(); } });
    return el('p', {}, el('label', { for: id }, t(key)), ' ', input);
  }

  function choice(value: Source, key: StringKey): HTMLElement {
    return el('label', { class: 'check' },
      el('input', { type: 'radio', name: 'offline-source', id: `offline-source-${value}`, value, checked: source === value,
        onchange: () => { source = value; reset(); renderInputs(); } }),
      el('span', {}, t(key)));
  }

  function renderInputs(): void {
    setChildren(
      inputs,
      dropZone({ id: 'offline-file', label: t('offline.file'), hint: t('offline.fileHint'), onFiles: (f) => { file = f[0] ?? null; reset(); renderInputs(); } }),
      picked(file),
      dropZone({ id: 'offline-receipt', label: t('offline.receipt'), hint: t('verify.dropReceiptHint'), accept: '.ots', onFiles: (f) => { receipt = f[0] ?? null; reset(); renderInputs(); } }),
      picked(receipt),
      el('fieldset', {}, el('legend', {}, t('offline.source')), choice('report', 'offline.sourceReport'), choice('manual', 'offline.sourceManual')),
      ...(source === 'report'
        ? [dropZone({ id: 'offline-report', label: t('offline.report'), hint: t('offline.reportHint'), accept: '.json', onFiles: (f) => { saved = f[0] ?? null; reset(); renderInputs(); } }), picked(saved)]
        : [field('offline-height', 'offline.height', 'height'), field('offline-hash', 'offline.hash', 'hash'), field('offline-header', 'offline.header', 'header')]),
    );
  }

  function cancel(): void {
    reset();
    settleFocus(actions.querySelector('#offline-run'), {}, out);
  }

  function renderActions(): void {
    const ready = file !== null && receipt !== null && (source === 'report' ? saved !== null : Object.values(typed).every((v) => v.trim() !== ''));
    setChildren(actions,
      el('button', { id: 'offline-run', type: 'button', class: 'button primary', disabled: !ready || abort !== null, onclick: () => void run(), onkeydown: ignoreRepeat }, t('offline.run')),
      abort ? el('button', { id: 'offline-cancel', type: 'button', class: 'button', onclick: cancel }, t('common.cancel')) : null,
    );
  }

  async function run(): Promise<void> {
    if (!file || !receipt || abort) return;
    const original = file;
    const proof = receipt;
    const report = source === 'report' ? saved : null;
    const controller = new AbortController();
    abort = controller;
    const operation = ++generation;
    const current = (): boolean => operation === generation && !controller.signal.aborted && out.isConnected;
    const held = focusOn(actions);
    show({ kind: 'working' });
    if (held) waitAt(out, held);
    renderActions();
    try {
      let evidence: TrustedHeaderEvidence;
      try {
        if (report) {
          if (report.size > MAX_REPORT_BYTES) throw new UnalteredError('SOURCE_INVALID', 'This is not a valid Unaltered verification report.');
          evidence = parseSavedHeaderEvidence(await report.text());
        } else {
          evidence = manualEvidence(typed.height.trim(), typed.hash.trim(), typed.header.trim());
        }
        // Before hashing a possibly large file, as the CLI does.
        checkTrustedHeader(evidence);
      } catch (e) {
        if (current()) finish({ state: 'INVALID_HEADER', trust: 'USER_SUPPLIED_HEADER', detail: safeMessage(e) }, null);
        return;
      }
      if (!current()) return;
      if (proof.size > LIMITS.maxInputBytes) throw new UnalteredError('PROOF_TOO_LARGE', 'The receipt file is too large.');
      const { digest, hex } = await hashBlob(original, { signal: controller.signal });
      const bytes = new Uint8Array(await proof.arrayBuffer());
      if (current()) finish(verifyWithTrustedHeader(digest, bytes, evidence), hex);
    } catch (e) {
      if (current()) show(isAbort(e) ? null : { kind: 'error', message: safeMessage(e) });
    } finally {
      if (current()) {
        abort = null;
        const waiting = focusOn(actions) ?? held;
        renderActions();
        settleFocus(out.querySelector('h3') ?? actions.querySelector('#offline-run'), waiting, out);
      }
    }
  }

  function finish(report: TrustedHeaderReport, hex: string | null): void {
    show({ kind: 'result', report, hex });
    announce(t(`offline.state.${report.state}`), owner);
  }

  function render(next: Shown): Child[] {
    if (!next) return [];
    if (next.kind === 'working') return [el('p', { role: 'status' }, t('verify.working'))];
    if (next.kind === 'error') return [el('p', { class: 'error', role: 'alert' }, coreText(next.message))];
    const r = next.report;
    const matched = r.state === 'MATCHED_TRUSTED_HEADER';
    const rows: Child[] = [];
    if (next.hex) rows.push(el('dt', {}, t('verify.d.fingerprint')), el('dd', {}, el('code', { class: 'digest' }, groupHex(next.hex))));
    if (r.bitcoin) {
      rows.push(
        el('dt', {}, t('offline.d.height')), el('dd', {}, String(r.bitcoin.height)),
        el('dt', {}, t('offline.d.hash')), el('dd', {}, el('code', { class: 'digest' }, r.bitcoin.hashHex)),
        el('dt', {}, t('offline.d.time')), el('dd', {}, r.bitcoin.blockTimeUtc),
      );
    }
    return [el('div', { class: 'result offline-card', 'data-state': r.state, role: 'status' },
      el('div', { class: 'result-head' }, el('span', { class: 'icon', 'aria-hidden': 'true' }, ICON[r.state]), el('h3', {}, t(`offline.state.${r.state}`))),
      el('p', {}, t(`offline.body.${r.state}`)),
      // The matched detail repeats the trust statement below, which is translated.
      matched ? null : el('p', { class: 'muted' }, coreText(r.detail)),
      r.state === 'PENDING' ? el('p', { class: 'notice pending' }, t('copy.pendingNotProof')) : null,
      r.bitcoin ? el('p', {}, t('offline.time', { time: r.bitcoin.blockTimeUtc })) : null,
      rows.length > 0 ? el('dl', { class: 'details' }, ...rows) : null,
      matched ? el('div', { class: 'notice trust' },
        el('p', {}, el('strong', {}, t('offline.trustTitle')), ' ', t('offline.trust')),
        el('p', {}, t('offline.trustReport')),
      ) : null,
    )];
  }

  function relabel(): void {
    summary.textContent = t('offline.title');
    intro.textContent = t('offline.intro');
    renderInputs();
    renderActions();
    setChildren(out, ...render(shown));
  }

  relabel();
  return { root, relabel };
}
