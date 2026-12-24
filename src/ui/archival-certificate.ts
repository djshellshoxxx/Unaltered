import { encodeArchivalQr } from '../core/archive/qr-encode';
import { createArchivalPrintSheet, type CertificateContext } from '../core/archive/qr-print';
import type { QrPaper, QrPreference } from '../core/archive/qr-plan';
import { parseProof } from '../core/ots/codec';
import { toHex } from '../core/bytes';
import { LIMITS } from '../core/ots/types';
import { dropZone, el, formatBytes } from './dom';
import { downloadLink, revokeOwner } from './download';
import { archiveText as t } from './archive-strings';

interface CertificatePreview {
  close(restoreFocus?: boolean): void;
  relabel(): void;
}
let activePreview: CertificatePreview | null = null;
// Every receipt panel prints to the same sheet. Order requests across panels, including those still reading.
let previewRequest = 0;

export interface ArchivalCertificateView {
  root: HTMLElement;
  relabel(): void;
  dispose(): void;
}

/** Reused by Stamp and Verify; encoding is never submitted to a remote service. */
export function archivalCertificateControls(readReceipt: () => Promise<Uint8Array>,
  verified?: { receiptSha256: string; fileSha256: string; bitcoin: NonNullable<CertificateContext['verifiedBitcoin']> },
  onSaved?: () => void): ArchivalCertificateView {
  let preference: QrPreference = 'auto';
  let paper: QrPaper = 'a4';
  let includeLabel = false;
  let documentLabel = '';
  let busy = false;
  let disposed = false;
  let ownPreview: CertificatePreview | null = null;
  let statusKey: Parameters<typeof t>[0] | null = null;
  const status = el('p', { role: 'status' });
  const root = el('div', { class: 'archival-controls' });
  const summary = el('summary', {}, t('archive.options'));
  const advanced = el('details', {}, summary);
  const correctionLegend = el('legend', {}, t('archive.correction'));
  const paperLegend = el('legend', {}, t('archive.paper'));
  const ecc = el('fieldset', {}, correctionLegend);
  const paperChoices = el('fieldset', {}, paperLegend);
  const automatic = el('span', {}, t('archive.auto'));
  const maximum = el('span', {}, t('archive.maximum'));
  const help = el('p', { class: 'muted' }, t('archive.correctionHelp'));
  const show = (key: Parameters<typeof t>[0]): void => { statusKey = key; status.textContent = t(key); };
  // Per-panel radio names cannot interfere with another receipt's settings.
  const panelId = nextPanelId++;
  for (const level of ['auto', 'L', 'M', 'Q', 'H'] as const) {
    ecc.appendChild(el('label', { class: 'check' }, el('input', { type: 'radio', name: `archive-ecc-${panelId}`,
      value: level, checked: level === 'auto', onchange: () => { preference = level; } }),
      level === 'auto' ? automatic : level === 'H' ? maximum : level));
  }
  for (const size of ['a4', 'letter'] as const) {
    paperChoices.appendChild(el('label', { class: 'check' }, el('input', { type: 'radio', name: `archive-paper-${panelId}`,
      value: size, checked: size === 'a4', onchange: () => { paper = size; } }), size === 'a4' ? 'A4' : 'US Letter'));
  }
  advanced.appendChild(ecc); advanced.appendChild(paperChoices);
  advanced.appendChild(help);
  const labelInput = el('input', { type: 'text', maxlength: 160, disabled: true,
    'aria-label': t('archive.documentLabel'), placeholder: t('archive.documentLabelPlaceholder'),
    oninput: (event: Event) => { documentLabel = (event.target as HTMLInputElement).value; } });
  const labelCheckbox = el('input', { type: 'checkbox', onchange: (event: Event) => {
    includeLabel = (event.target as HTMLInputElement).checked;
    labelInput.disabled = !includeLabel;
  } });
  const labelText = el('span', {}, t('archive.includeLabel'));
  const labelOption = el('label', { class: 'check' }, labelCheckbox, labelText);
  const labelHelp = el('p', { class: 'muted' }, t('archive.labelHelp'));
  const button = el('button', { type: 'button', class: 'button small', title: t('archive.previewHelp'), onclick: () => { void preview(); } }, t('archive.preview'));
  async function preview(): Promise<void> {
    if (busy || disposed) return;
    const request = ++previewRequest;
    const current = (): boolean => request === previewRequest && !disposed && root.isConnected;
    activePreview?.close(false);
    const selected = { preference, paper };
    const approvedLabel = includeLabel ? documentLabel.trim() : '';
    busy = true; button.disabled = true; show('archive.preparing');
    try {
      const receipt = await readReceipt();
      if (!current()) return;
      const bytes = receipt.slice();
      if (bytes.length > LIMITS.maxInputBytes) throw new Error('Receipt too large');
      const proof = parseProof(bytes);
      // Yield before CPU-bound matrix generation so status and cancellation/navigation can paint.
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (!current()) return;
      const { symbols, plan } = await encodeArchivalQr(bytes, selected);
      const sha = toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
      if (!current()) return;
      const evidenceMatches = verified && verified.receiptSha256 === sha &&
        verified.fileSha256 === toHex(proof.digest);
      const sheet = createArchivalPrintSheet(symbols, sha, bytes.length, plan.paper, toHex(proof.digest), {
        documentLabel: approvedLabel || undefined,
        generatedAt: new Date().toISOString(),
        verificationStatus: evidenceMatches ? 'verified' : 'not-checked',
        verifiedBitcoin: evidenceMatches ? verified.bitcoin : undefined,
        appVersion: document.getElementById('version')?.textContent?.trim() || 'unknown',
        buildId: document.getElementById('build-hash')?.textContent?.trim() || 'unknown',
      });
      const heading = el('h2', { tabindex: -1 }, t('archive.previewTitle'));
      // Focusable, so that a click on its text counts as being here when a run behind it ends.
      const previewRoot = el('section', { class: 'archival-preview', tabindex: -1, 'aria-label': t('archive.previewTitle') });
      const toolbar = el('div', { class: 'archival-toolbar' });
      const close = (restoreFocus = true): void => {
        revokeOwner(previewRoot);
        previewRoot.remove();
        if (activePreview === presentation) activePreview = null;
        if (ownPreview === presentation) ownPreview = null;
        if (restoreFocus && button.isConnected) button.focus();
      };
      const printButton = el('button', { type: 'button', class: 'button', onclick: () => window.print() }, t('archive.print'));
      const closeButton = el('button', { type: 'button', class: 'button', onclick: () => close() }, t('archive.close'));
      const digitalReceipt = downloadLink(t('archive.saveDigital'), 'unaltered-receipt.ots', bytes,
        'application/octet-stream', onSaved, { owner: previewRoot, key: 'original-receipt' });
      const digitalAdvice = el('strong', {}, t('archive.digitalFirst'));
      const digitalExplanation = el('span', {}, ' ' + t('archive.digitalHelp'));
      const digitalGuidance = el('p', { class: 'archival-digital-guidance' }, digitalAdvice, digitalExplanation);
      const pngButtons: { button: HTMLButtonElement; index: number }[] = [];
      const description = el('p', {}, t('archive.summary', { symbols: symbols.length, pages: plan.pages, level: plan.level }));
      toolbar.appendChild(digitalReceipt);
      toolbar.appendChild(printButton);
      toolbar.appendChild(closeButton);
      const pngList = el('div', { class: 'archival-png-list' });
      toolbar.appendChild(pngList);
      for (const canvas of Array.from(sheet.querySelectorAll<HTMLCanvasElement>('canvas[data-archival-frame]'))) {
        const index = Number(canvas.dataset.archivalFrame);
        const pngButton = el('button', { type: 'button', class: 'button small', onclick: () => {
          canvas.toBlob(blob => {
            if (!blob || !previewRoot.isConnected) return;
            const url = URL.createObjectURL(blob);
            const link = el('a', { href: url, download: `unaltered-qr-${String(index + 1).padStart(4, '0')}-of-${String(symbols.length).padStart(4, '0')}.png` });
            link.click(); setTimeout(() => URL.revokeObjectURL(url), 60_000);
          }, 'image/png');
        } }, t('archive.png', { index: index + 1, total: symbols.length }));
        pngButtons.push({ button: pngButton, index });
        pngList.appendChild(pngButton);
      }
      const presentation: CertificatePreview = {
        close,
        relabel() {
          sheet.relabel();
          heading.textContent = t('archive.previewTitle');
          previewRoot.setAttribute('aria-label', t('archive.previewTitle'));
          printButton.textContent = t('archive.print');
          closeButton.textContent = t('archive.close');
          digitalReceipt.textContent = t('archive.saveDigital');
          digitalAdvice.textContent = t('archive.digitalFirst');
          digitalExplanation.textContent = ' ' + t('archive.digitalHelp');
          description.textContent = t('archive.summary', { symbols: symbols.length, pages: plan.pages, level: plan.level });
          for (const { button, index } of pngButtons) button.textContent = t('archive.png', { index: index + 1, total: symbols.length });
        },
      };
      previewRoot.appendChild(heading);
      previewRoot.appendChild(digitalGuidance);
      previewRoot.appendChild(description);
      previewRoot.appendChild(toolbar); previewRoot.appendChild(sheet);
      document.body.appendChild(previewRoot); activePreview = ownPreview = presentation;
      heading.focus(); heading.scrollIntoView({ block: 'start' }); show('archive.ready');
    } catch {
      if (current()) show('archive.failed');
    } finally {
      busy = false;
      button.disabled = false;
      if (request !== previewRequest) { statusKey = null; status.textContent = ''; }
    }
  }
  root.appendChild(advanced); root.appendChild(labelOption); root.appendChild(labelInput);
  root.appendChild(labelHelp); root.appendChild(button); root.appendChild(status);
  return {
    root,
    relabel() {
      summary.textContent = t('archive.options');
      labelText.textContent = t('archive.includeLabel');
      labelInput.setAttribute('aria-label', t('archive.documentLabel'));
      labelInput.placeholder = t('archive.documentLabelPlaceholder');
      labelHelp.textContent = t('archive.labelHelp');
      correctionLegend.textContent = t('archive.correction');
      paperLegend.textContent = t('archive.paper');
      automatic.textContent = t('archive.auto');
      maximum.textContent = t('archive.maximum');
      help.textContent = t('archive.correctionHelp');
      button.textContent = t('archive.preview');
      button.title = t('archive.previewHelp');
      if (statusKey) status.textContent = t(statusKey);
      ownPreview?.relabel();
    },
    dispose() {
      disposed = true;
      ownPreview?.close(false);
      root.remove();
    },
  };
}
let nextPanelId = 1;

export function archivalCertificateImport(): ArchivalCertificateView {
  const label = document.createTextNode(t('archive.receiptInput'));
  const picked = el('p', { class: 'picked', role: 'status' });
  const heading = el('h3', {}, t('archive.title'));
  const intro = el('p', { class: 'muted' }, t('archive.intro'));
  const root = el('section', { class: 'archival-import' }, heading, intro);
  let controls: ArchivalCertificateView | null = null;
  function select(files: File[]): void {
    const selected = files[0];
    controls?.dispose();
    controls = null;
    picked.textContent = selected ? `${selected.name} · ${formatBytes(selected.size)}` : '';
    if (!selected) return;
    controls = archivalCertificateControls(async () => {
      if (selected.size > LIMITS.maxInputBytes) throw new Error('Receipt too large');
      return new Uint8Array(await selected.arrayBuffer());
    });
    root.appendChild(controls.root);
  }
  root.append(dropZone({ id: 'archive-receipt', accept: '.ots', label, onFiles: select, onClear: () => select([]) }), picked);
  return {
    root,
    relabel() {
      heading.textContent = t('archive.title');
      intro.textContent = t('archive.intro');
      label.data = t('archive.receiptInput');
      controls?.relabel();
    },
    dispose() { controls?.dispose(); controls = null; root.remove(); },
  };
}
