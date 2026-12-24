import { sha256 } from '@noble/hashes/sha2.js';
// Verify view (FR-7, FR-8, FR-11); receipt upgrade (FR-6) and the offline header check are mounted from their own modules.
import { archivalCertificateControls, type ArchivalCertificateView } from '../archival-certificate';
import { fromHex, groupHex, toHex } from '../../core/bytes';
import { createEvidenceZip } from '../../core/reports/evidence-zip';
import { isAbort, safeMessage } from '../../core/errors';
import { hashBlob } from '../../core/hash/hasher';
import { awaitAbortable } from '../../core/hash/stream';
import { verify, type VerifyReport } from '../../core/ots/verify';
import { announce, dropZone, el, formatBytes, setChildren } from '../dom';
import { revokeAll, revokeOwner } from '../download';
import { verifyConfigFromSettings } from '../state';
import { coreText } from '../core-text';
import { t } from '../strings';
import { createOfflinePanel } from './offline-header';
import { createUpgradePanel } from './upgrade';
import { mountBatch } from './verify-batch';
import { checkReceiptSize, renderReport, reportTitleKey } from './verify-result';

export { renderReport };

const HEX64 = /^[0-9a-f]{64}$/;

export interface VerifyView {
  setPrefill(hex: string | null): void;
  /** Re-renders every visible string in the current language from the retained state; never restarts work. */
  relabel(): void;
}

// What an output area shows, kept as data so a language switch can render it again without repeating the work.
type Shown =
  | { kind: 'hashing'; progress: number }
  | { kind: 'sources' }
  | { kind: 'evidence-limit' }
  | { kind: 'report'; report: VerifyReport; hex: string; fromLink: boolean; certificate: ArchivalCertificateView }
  | { kind: 'error'; message: string }
  | null;

export function mountVerify(root: HTMLElement): VerifyView {
  revokeAll();
  let file: File | null = null;
  let receipt: File | null = null;
  let prefill: string | null = null;
  let busy = false;
  let exporting = false;
  let abort: AbortController | null = null;
  let generation = 0;

  const inputs = el('div', { class: 'inputs' });
  const actions = el('div', { class: 'actions' });
  const out = el('div', { class: 'verify-result', 'aria-live': 'polite' });
  const upgradePanel = createUpgradePanel();
  const offlinePanel = createOfflinePanel(root);
  let shown: Shown = null;
  // The last file digest, so "Try again" repeats only the network step and never re-reads a large file.
  let hashed: { file: File; digest: Uint8Array; hex: string } | null = null;
  const batch = mountBatch(root);

  function show(next: Shown): void {
    if (next !== shown) {
      if (shown?.kind === 'report') shown.certificate.dispose();
      revokeOwner(out);
    }
    shown = next;
    setChildren(out, render(next));
  }

  // Supersedes any running verification: its result is discarded, so its hash worker and requests are stopped too.
  function resetVerification(): void {
    generation++;
    busy = false;
    exporting = false;
    abort?.abort();
    abort = null;
    show(null);
  }

  function renderInputs(): void {
    setChildren(
      inputs,
      el('h3', {}, t('verify.step1')),
      prefill
        ? el(
            'div',
            { class: 'notice' },
            el('p', {}, t('verify.prefilled')),
            el('code', { class: 'digest' }, groupHex(prefill)),
            el('button', { type: 'button', class: 'button small', onclick: () => ((prefill = null), resetVerification(), renderInputs(), renderActions()) }, t('common.remove')),
          )
        : null,
      dropZone({ id: 'verify-file', label: t('verify.dropFile'), hint: t('verify.dropFileHint'), help: t('help.verifyFile'), onFiles: (f) => ((file = f[0] ?? null), (prefill = file ? null : prefill), resetVerification(), renderInputs(), renderActions()) }),
      file ? el('p', { class: 'picked' }, `${file.name} · ${formatBytes(file.size)}`) : null,
      el('h3', {}, t('verify.step2')),
      dropZone({ id: 'verify-receipt', label: t('verify.dropReceipt'), hint: t('verify.dropReceiptHint'), help: t('help.verifyReceipt'), accept: '.ots', onFiles: (f) => ((receipt = f[0] ?? null), resetVerification(), renderInputs(), renderActions()) }),
      receipt ? el('p', { class: 'picked' }, `${receipt.name} · ${formatBytes(receipt.size)}`) : null,
    );
  }

  function renderActions(): void {
    setChildren(
      actions,
      el('button', { type: 'button', class: 'button primary big', disabled: busy || exporting || !receipt || (!file && !prefill), onclick: () => void run() }, busy ? t('verify.checking') : t('verify.check')),
      busy || exporting ? el('button', { type: 'button', class: 'button', onclick: () => { resetVerification(); renderActions(); } }, t('common.cancel')) : null,
      file && receipt && !busy ? el('button', { type: 'button', class: 'button', disabled: exporting, onclick: () => void downloadEvidenceBundle() }, exporting ? t('evidence.preparing') : t('evidence.downloadZip')) : null,
    );
  }

  async function downloadEvidenceBundle(): Promise<void> {
    if (!file || !receipt || busy || exporting) return;
    const selectedFile = file;
    const selectedReceipt = receipt;
    const operation = ++generation;
    const controller = new AbortController();
    const current = (): boolean => operation === generation && !controller.signal.aborted && out.isConnected;
    exporting = true;
    abort = controller;
    renderActions();
    try {
      if (selectedFile.size + selectedReceipt.size > 16 * 1024 * 1024) {
        show({ kind: 'evidence-limit' });
        return;
      }
      const [original, proof] = await awaitAbortable(Promise.all([selectedFile.arrayBuffer(), selectedReceipt.arrayBuffer()]), controller.signal);
      if (!current()) return;
      const archive = await awaitAbortable(createEvidenceZip(new Uint8Array(original), new Uint8Array(proof)), controller.signal);
      if (!current()) return;
      const blob = new Blob([archive as BlobPart], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const link = el('a', { href: url, download: 'unaltered-evidence.zip' });
      try { link.click(); } finally {
        // Defer revocation until after the browser has consumed the click, even if the click itself fails.
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
    } catch (error) {
      if (current()) show(isAbort(error) ? null : { kind: 'error', message: safeMessage(error) });
    } finally {
      if (current()) {
        exporting = false;
        abort = null;
        renderActions();
      }
    }
  }

  async function run(retry = false): Promise<void> {
    if (!receipt || busy || exporting) return;
    const selectedReceipt = receipt;
    const selectedFile = file;
    const selectedPrefill = prefill;
    const operation = ++generation;
    const controller = new AbortController();
    const current = (): boolean => operation === generation && !controller.signal.aborted && out.isConnected;
    busy = true;
    abort = controller;
    renderActions();
    // The retry button is about to go; hold keyboard users at the result area until there is an answer.
    if (retry) {
      out.setAttribute('tabindex', '-1');
      out.focus();
    }
    show(selectedFile ? { kind: 'hashing', progress: 0 } : { kind: 'sources' });
    try {
      checkReceiptSize(selectedReceipt);
      let digest: Uint8Array;
      let hex: string;
      if (retry && selectedFile && hashed?.file === selectedFile) {
        ({ digest, hex } = hashed);
        show({ kind: 'sources' });
      } else if (selectedFile) {
        const onProgress = (done: number): void => {
          if (!current() || shown?.kind !== 'hashing') return;
          // Only the bar moves: replacing the text would make screen readers repeat it on every chunk.
          shown.progress = selectedFile.size === 0 ? 1 : Math.min(1, done / selectedFile.size);
          const bar = out.querySelector('progress');
          if (bar) bar.value = shown.progress;
        };
        const h = await hashBlob(selectedFile, { signal: controller.signal, onProgress });
        if (!current()) return;
        digest = h.digest;
        hex = h.hex;
        hashed = { file: selectedFile, digest, hex };
        show({ kind: 'sources' });
      } else {
        hex = selectedPrefill!;
        digest = fromHex(hex);
      }
      const bytes = new Uint8Array(await selectedReceipt.arrayBuffer());
      if (!current()) return;
      const report = await verify(digest, bytes, verifyConfigFromSettings(controller.signal));
      if (!current()) return;
      const receiptSha256 = toHex(sha256(bytes));
      if (!current()) return;
      const certificate = archivalCertificateControls(async () => bytes, selectedFile !== null && report.state === 'VERIFIED' && report.bitcoin ? {
        receiptSha256, fileSha256: hex, bitcoin: {
          height: report.bitcoin.height,
          blockHash: report.bitcoin.blockHash,
          blockTimeUtc: report.bitcoin.blockTimeUtc,
          sourcesAgreeing: report.bitcoin.sourcesAgreeing,
        },
      } : undefined);
      show({ kind: 'report', report, hex, fromLink: selectedFile === null, certificate });
      announce(t(reportTitleKey(report.state, selectedFile === null)), root);
      if (retry) focusAnswer('h3');
    } catch (e) {
      if (current()) show(isAbort(e) ? null : { kind: 'error', message: safeMessage(e) });
      if (current() && retry) focusAnswer('.error');
    } finally {
      if (current()) {
        busy = false;
        abort = null;
        renderActions();
      }
    }
  }

  /** After a retry: focus the answer, unless the user has moved elsewhere in the meantime. */
  function focusAnswer(selector: string): void {
    const active = document.activeElement;
    if (active && active.isConnected && active !== document.body && !out.contains(active)) return;
    const answer = out.querySelector<HTMLElement>(selector);
    answer?.setAttribute('tabindex', '-1');
    answer?.focus();
  }

  function render(next: Shown): Node | null {
    if (!next) return null;
    if (next.kind === 'evidence-limit') return el('p', { class: 'error', role: 'alert' }, t('evidence.limit'));
    if (next.kind === 'hashing') return el('label', { class: 'progress-label' }, t('verify.hashing'), el('progress', { max: 1, value: next.progress }));
    if (next.kind === 'sources') return el('p', { role: 'status' }, t('verify.sources'));
    if (next.kind === 'error') return el('p', { class: 'error', role: 'alert' }, coreText(next.message));
    if (next.kind === 'report') {
      const reportCard = renderReport(next.report, next.hex, next.fromLink, out);
      if (next.report.state === 'UNREACHABLE') {
        reportCard.appendChild(el('button', { id: 'verify-retry', type: 'button', class: 'button', onclick: () => void run(true) }, t('verify.tryAgain')));
      }
      reportCard.appendChild(next.certificate.root);
      return reportCard;
    }
    return null;
  }

  function renderFrame(): void {
    setChildren(
      root,
      el('h2', { id: 'verify-h', tabindex: -1 }, t('verify.title')),
      el('p', { class: 'lead' }, t('copy.stays')),
      inputs,
      actions,
      out,
      offlinePanel.root,
      el('hr'),
      batch.root,
      el('hr'),
      upgradePanel.root,
    );
  }

  renderFrame();
  renderInputs();
  renderActions();

  return {
    setPrefill(hex) {
      const next = hex && HEX64.test(hex) ? hex : null;
      if (next !== prefill) resetVerification();
      prefill = next;
      // A link and a chosen file are alternatives: Check uses the file when there is one, so showing both would mislead.
      if (next) file = null;
      renderInputs();
      renderActions();
    },
    relabel() {
      renderFrame();
      renderInputs();
      renderActions();
      offlinePanel.relabel();
      batch.relabel();
      upgradePanel.relabel();
      if (shown?.kind === 'report') shown.certificate.relabel();
      setChildren(out, render(shown));
    },
  };
}
