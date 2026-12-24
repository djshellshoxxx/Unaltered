// Stamp view (FR-1..FR-5, FR-10, FR-11, FR-12): pick file(s), optionally clean, fingerprint, create receipt.
import { archivalCertificateControls, type ArchivalCertificateView } from '../archival-certificate';
import { groupHex } from '../../core/bytes';
import { isAbort, safeMessage, UnalteredError } from '../../core/errors';
import { hashBlob, type HashResult } from '../../core/hash/hasher';
import { calendarsOf, MAX_STAMP_FILES, stampBatch, type CalendarResult } from '../../core/ots/calendar';
import { MIME, detectBlob, stripMetadata, type FileKind, type StripOutcome } from '../../core/strip';
import { announce, copyText, dropZone, el, flash, formatBytes, setChildren } from '../dom';
import { cleanedName, downloadLink, receiptName, revokeAll, revokeOwner } from '../download';
import { stampConfigFromSettings } from '../state';
import { coreText } from '../core-text';
import { uniqueNames } from '../../core/reports/stored-zip';
import { addReceipt, isEnabled, loadReceipts } from '../store';
import { t } from '../strings';
import { bundleButton, MAX_BUNDLE_BYTES, saveZip, tooLargeToBundle, uniqueCopyName } from './stamp-bundle';

type ItemError =
  | { kind: 'cancelled' }
  | { kind: 'rejected'; reason: string }
  | { kind: 'failure'; message: string };

interface Item {
  id: number;
  file: File;
  kind: FileKind;
  strip: boolean;
  outcome: StripOutcome | null;
  /** Download name of the cleaned copy; also names its receipt. */
  copyName: string | null;
  hash: HashResult | null;
  progress: number;
  busy: boolean;
  /** Set while the cleaning choice, which had the focus, is hidden for processing. */
  toggled: boolean;
  queued: boolean;
  error: ItemError | null;
  downloadedCleaned: boolean;
  ackHidden: boolean;
  ackOrientation: boolean;
  proof: Uint8Array | null;
  downloadedReceipt: boolean;
  certificate: { receipt: Uint8Array; view: ArchivalCertificateView } | null;
  label: string;
  savedToList: boolean | null;
  abort: AbortController;
  card: HTMLElement;
}

function throwIfCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new UnalteredError('ABORTED', 'Cancelled.');
}

function itemErrorText(error: ItemError): string {
  if (error.kind === 'cancelled') return t('stamp.cancelled');
  if (error.kind === 'rejected') return t('stamp.rejected', { reason: coreText(error.reason) });
  return coreText(error.message);
}

// Kinds the cleaner can rewrite (images and audio).
const isImage = (k: FileKind): boolean => k === 'jpeg' || k === 'png' || k === 'wav' || k === 'mp3';
const MAX_CONCURRENT_FILES = 2;

export interface StampView {
  /** Re-renders every visible string in the current language from the retained state; never restarts work. */
  relabel(): void;
  /** Brings the save-to-list row of cards already drawn in line with what Settings changed since. */
  refreshSaveRows(): void;
}

// Without this the browser drops unsaved receipts on reload or navigation and says nothing.
function holdPage(e: BeforeUnloadEvent): void {
  e.preventDefault();
  e.returnValue = true; // older browsers ignore preventDefault here
}

export function mountStamp(root: HTMLElement): StampView {
  revokeAll();
  let nextId = 1;
  const items: Item[] = [];
  const pending: Item[] = [];
  let active = 0;
  let stamping = false;
  let stampAbort: AbortController | null = null;
  let lastCalendars: CalendarResult[] | null = null;
  let stampError: string | null = null;
  let selectionError: 'stamp.batchLimit' | 'stamp.batchBusy' | null = null;
  let zipping = false;
  let zipError: 'stamp.zipFailed' | 'stamp.zipChanged' | null = null;
  let shownZipError = '';
  let wasBusy = false;
  let wasAllReady = false;
  let shownResult = '';

  const list = el('div', { class: 'items', role: 'list' });
  const selectionNotice = el('div', { class: 'selection-notice' });
  const bulk = el('div', { class: 'bulk' });
  const zipNotice = el('div', { class: 'zip-notice' });
  const actions = el('div', { class: 'actions' });
  const result = el('div', { class: 'stamp-result', 'aria-live': 'polite', tabindex: -1 });

  function cleanedOf(it: Item): Extract<StripOutcome, { kind: 'cleaned' }> | null {
    return it.outcome && it.outcome.kind === 'cleaned' ? it.outcome : null;
  }

  function ready(it: Item): boolean {
    if (it.busy || it.error || !it.hash) return false;
    const c = cleanedOf(it);
    if (c) {
      if (!it.downloadedCleaned) return false;
      if (c.orientation !== undefined && c.orientation !== 1 && !it.ackOrientation) return false;
      return true;
    }
    return it.ackHidden;
  }

  // A receipt exists only in memory until it is downloaded.
  const unsaved = (it: Item): boolean => !!it.proof && !it.downloadedReceipt;
  const mayDiscard = (it: Item): boolean => !unsaved(it) || confirm(t('stamp.confirmDiscard'));
  // Listening only while something can be lost: a permanent listener costs the back/forward cache.
  function guardUnsaved(): void {
    if (items.some(unsaved)) window.addEventListener('beforeunload', holdPage);
    else window.removeEventListener('beforeunload', holdPage);
  }

  function markSaved(it: Item): void {
    it.downloadedReceipt = true;
    guardUnsaved();
  }

  const receiptFor = (it: Item): string => receiptName(it.copyName ?? it.file.name);

  const freeCopyName = (it: Item, format: Parameters<typeof uniqueCopyName>[1]): string =>
    uniqueCopyName(it.file.name, format, items.filter((other) => other !== it).map((other) => other.copyName ?? other.file.name));
  const sameReceiptName = (a: Item, b: Item): boolean => receiptFor(a).toLowerCase() === receiptFor(b).toLowerCase();
  // A copy still sharing its name with a file stamped as is: it was saved or stamped under it before that file arrived.
  const nameClash = (it: Item): boolean => !it.busy && !it.copyName && items.some((o) => o !== it && !!o.copyName && sameReceiptName(o, it));

  // A file stamped as is keeps its own name, so a cleaned copy that took it first gives way while nothing relies on it.
  function reclaimName(it: Item): void {
    for (const other of items) {
      const c = cleanedOf(other);
      if (other === it || !c || other.downloadedCleaned || other.proof || !sameReceiptName(other, it)) continue;
      other.copyName = freeCopyName(other, c.format);
      refreshItem(other);
    }
  }

  // Items that still need the "may contain hidden data" acknowledgement before their first receipt.
  const needsAck = (it: Item): boolean => !it.busy && !it.error && !!it.hash && !it.proof && !cleanedOf(it);

  function enqueue(it: Item): void {
    it.abort.abort();
    revokeOwner(it);
    zipError = null;
    it.abort = new AbortController();
    it.busy = true;
    it.queued = true;
    it.error = null;
    it.hash = null;
    it.outcome = null;
    it.copyName = null;
    // A receipt belongs to the previous byte target; changing cleaning requires a new stamp.
    it.proof = null;
    it.downloadedReceipt = false;
    it.savedToList = null;
    lastCalendars = null;
    stampError = null;
    it.progress = 0;
    it.downloadedCleaned = false;
    it.ackHidden = false;
    it.ackOrientation = false;
    refreshItem(it);
    refreshActions();
    pending.push(it);
    drain();
  }

  function drain(): void {
    while (active < MAX_CONCURRENT_FILES && pending.length > 0) {
      const it = pending.shift()!;
      if (!items.includes(it) || it.abort.signal.aborted) continue;
      it.queued = false;
      active++;
      void process(it, it.abort.signal).finally(() => {
        active--;
        drain();
      });
    }
  }

  function cancel(it: Item): void {
    it.abort.abort();
    if (it.queued) {
      pending.splice(pending.indexOf(it), 1);
      it.queued = false;
      it.busy = false;
      it.error = { kind: 'cancelled' };
      refreshItem(it);
      refreshActions();
    }
  }

  async function process(it: Item, signal: AbortSignal): Promise<void> {
    refreshItem(it);
    try {
      it.kind = await detectBlob(it.file, signal);
      throwIfCancelled(signal);
      let target: Blob = it.file;
      if (isImage(it.kind) && it.strip) {
        const out = await stripMetadata(it.file, signal);
        throwIfCancelled(signal);
        it.outcome = out;
        if (out.kind === 'rejected') {
          it.error = { kind: 'rejected', reason: out.reason };
          it.busy = false;
          refreshItem(it);
          refreshActions();
          return;
        }
        if (out.kind === 'cleaned') {
          target = out.output;
          it.copyName = freeCopyName(it, out.format);
        }
      }
      if (!it.copyName) reclaimName(it);
      const hash = await hashBlob(target, {
        signal,
        onProgress: (done) => {
          it.progress = target.size === 0 ? 1 : done / target.size;
          refreshProgress(it);
        },
      });
      throwIfCancelled(signal);
      it.hash = hash;
    } catch (e) {
      if (isAbort(e) || signal.aborted) {
        // A newer run or Remove owns the item now; only the item's own Cancel leaves it here to settle.
        if (it.abort.signal !== signal || !items.includes(it)) return;
        it.error = { kind: 'cancelled' };
      } else {
        it.error = { kind: 'failure', message: safeMessage(e) };
      }
    }
    it.busy = false;
    refreshItem(it);
    refreshActions();
  }

  function refreshProgress(it: Item): void {
    const p = it.card.querySelector('progress');
    if (p) p.value = it.progress;
  }

  function refreshItem(it: Item): void {
    const hadFocus = it.card.contains(document.activeElement);
    const c = cleanedOf(it);
    const kids: (Node | string | false | null)[] = [];
    kids.push(
      el(
        'div',
        { class: 'item-head' },
        el('strong', { class: 'item-name' }, it.file.name),
        el('span', { class: 'muted' }, ` · ${formatBytes(it.file.size)}`),
        el('button', { type: 'button', class: 'button small', onclick: () => remove(it), disabled: stamping }, t('common.remove')),
      ),
    );
    if (it.busy) {
      kids.push(el('label', { class: 'progress-label' }, t(it.queued ? 'stamp.queued' : 'stamp.working'), el('progress', { max: 1, value: it.progress })));
      kids.push(el('button', { type: 'button', class: 'button small', 'data-key': 'cancel', onclick: () => cancel(it) }, t('common.cancel')));
    }
    if (it.error) {
      kids.push(el('p', { class: 'error', role: 'alert' }, itemErrorText(it.error)));
      // A rejected file would only be rejected again. The key keeps focus from sliding onto Cancel after the click.
      if (it.error.kind !== 'rejected') kids.push(el('button', { type: 'button', class: 'button small', 'data-key': 'retry', disabled: stamping, onclick: () => enqueue(it) }, t('stamp.retry')));
    }

    if (!it.busy && !it.error && isImage(it.kind)) {
      kids.push(
        el(
          'label',
          { class: 'check' },
          el('input', { type: 'checkbox', 'data-key': 'strip', checked: it.strip, disabled: stamping, onchange: (e: Event) => {
            const box = e.target as HTMLInputElement;
            // Processing the file again discards its receipt.
            if (!mayDiscard(it)) {
              box.checked = it.strip;
              return;
            }
            it.strip = box.checked;
            it.toggled = document.activeElement === e.target;
            enqueue(it);
          } }),
          el('span', {}, t('stamp.stripLabel')),
        ),
      );
    }

    if (!it.busy && c) {
      kids.push(
        el(
          'div',
          { class: 'notice ok' },
          el('p', {}, t('stamp.cleanedNotice')),
          c.removed.length > 0 ? el('p', {}, t('stamp.removed'), ' ', c.removed.map((label) => coreText(label)).join('; ')) : el('p', {}, t('stamp.nothingRemoved')),
          c.colorProfileRemoved ? el('p', {}, t('stamp.colorProfile')) : null,
          el('p', { class: 'muted' }, t(c.format === 'wav' || c.format === 'mp3' ? 'stamp.limitsAudio' : 'stamp.limits')),
          downloadLink(t('stamp.downloadCleaned', { name: it.copyName ?? cleanedName(it.file.name, c.format) }), it.copyName ?? cleanedName(it.file.name, c.format), c.output, MIME[c.format], () => {
            it.downloadedCleaned = true;
            refreshItem(it);
            refreshActions();
          }, { owner: it, key: 'cleaned' }),
          it.downloadedCleaned ? el('p', { class: 'muted' }, t('stamp.cleanedDownloaded')) : el('p', { class: 'warn' }, t('stamp.mustDownload')),
          el('p', { class: 'muted' }, t('stamp.fileNameWarning')),
          c.orientation !== undefined && c.orientation !== 1
            ? el(
                'label',
                { class: 'check warn' },
                el('input', { type: 'checkbox', checked: it.ackOrientation, onchange: (e: Event) => ((it.ackOrientation = (e.target as HTMLInputElement).checked), refreshActions()) }),
                el('span', {}, t('stamp.orientationWarn')),
              )
            : null,
        ),
      );
    } else if (!it.busy && !it.error && it.hash) {
      const pdf = it.kind === 'pdf';
      kids.push(
        el(
          'div',
          { class: 'notice warn' },
          el('p', {}, pdf ? t('stamp.pdfWarn') : isImage(it.kind) ? t(it.strip ? 'stamp.stripUnsupportedWarn' : 'stamp.stripOffWarn') : t('stamp.unsupportedWarn')),
          it.outcome?.kind === 'unsupported' ? el('p', {}, coreText(it.outcome.reason)) : null,
          el(
            'label',
            { class: 'check' },
            el('input', { type: 'checkbox', checked: it.ackHidden, disabled: stamping, onchange: (e: Event) => ((it.ackHidden = (e.target as HTMLInputElement).checked), refreshActions()) }),
            el('span', {}, t('stamp.ack')),
          ),
        ),
      );
    }

    if (it.hash) {
      const hex = it.hash.hex;
      kids.push(
        el(
          'div',
          { class: 'fingerprint' },
          el('span', { class: 'label' }, t('stamp.fingerprint')),
          el('code', { class: 'digest', 'aria-label': t('stamp.fingerprintAria') }, groupHex(hex)),
          el('button', { type: 'button', class: 'button small', onclick: async (e: Event) => flash(e.target as HTMLElement, (await copyText(hex)) ? t('common.copied') : t('common.copyFailed'), root) }, t('common.copy')),
        ),
      );
    }

    if (nameClash(it)) kids.push(el('p', { class: 'warn name-clash' }, t('stamp.nameClash', { name: it.file.name })));

    if (it.proof) {
      if (it.certificate?.receipt !== it.proof) {
        it.certificate?.view.dispose();
        const receipt = it.proof;
        it.certificate = { receipt, view: archivalCertificateControls(async () => receipt, undefined, () => markSaved(it)) };
      }
      it.certificate.view.relabel();
      const name = receiptFor(it);
      const link = downloadLink(t('stamp.downloadReceipt', { name }), name, it.proof, 'application/octet-stream', () => markSaved(it), { owner: it, key: 'receipt' });
      link.setAttribute('data-key', 'receipt');
      kids.push(
        el(
          'div',
          { class: 'notice ok' },
          link,
          el('p', { class: 'muted' }, t('stamp.receiptName')),
          it.certificate.view.root,
          shareRow(it),
          labelRow(it),
        ),
      );
    } else {
      it.certificate?.view.dispose();
      it.certificate = null;
    }
    setChildren(it.card, ...kids);
    // Cancel/cleaning controls may disappear during a transition. Never leave focus on a detached control or move it
    // to an unrelated row action that happens to occupy the same position.
    // The cleaning choice comes back after processing, so its focus waits at the card.
    if (hadFocus && !it.card.contains(document.activeElement)) (it.toggled && it.busy ? it.card : root.querySelector<HTMLElement>('#stamp-file'))?.focus();
    if (!it.busy && it.toggled) {
      it.toggled = false;
      if (document.activeElement === it.card) it.card.querySelector<HTMLElement>('[data-key="strip"]')?.focus();
    }
  }

  function shareRow(it: Item): Node | null {
    // A page opened from disk has no address that another person could open.
    if (!it.hash || location.protocol === 'file:') return null;
    const link = `${location.origin}${location.pathname}#h=${it.hash.hex}`;
    return el(
      'div',
      { class: 'share' },
      el('button', { type: 'button', class: 'button small', onclick: async (e: Event) => flash(e.target as HTMLElement, (await copyText(link)) ? t('common.copied') : t('common.copyFailed'), root) }, t('stamp.copyLink')),
      el('span', { class: 'muted' }, ' ', t('stamp.linkNote')),
    );
  }

  function labelRow(it: Item): Node | null {
    if (!isEnabled() || !it.hash) return null;
    const hex = it.hash.hex;
    const saved = el('span', { class: 'muted', role: 'status' }, it.savedToList === null ? '' : t(it.savedToList ? 'stamp.savedToList' : 'stamp.saveFailed'));
    const input = el('input', {
      type: 'text', id: `label-${it.id}`, maxlength: 100, autocomplete: 'off', value: it.label,
      oninput: (event: Event) => {
        it.label = (event.target as HTMLInputElement).value;
        it.savedToList = null;
        saved.textContent = '';
      },
    });
    return el(
      'div',
      { class: 'label-row' },
      el('label', { for: `label-${it.id}` }, t('stamp.labelField')),
      input,
      el(
        'button',
        {
          type: 'button',
          class: 'button small',
          onclick: () => {
            const ok = addReceipt({ digestHex: hex, createdAtUtc: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), label: input.value });
            it.savedToList = ok;
            saved.textContent = ok ? t('stamp.savedToList') : t('stamp.saveFailed');
          },
        },
        t('stamp.saveToList'),
      ),
      saved,
    );
  }

  function drop(it: Item): void {
    revokeOwner(it);
    zipError = null;
    it.certificate?.view.dispose();
    items.splice(items.indexOf(it), 1);
    it.card.remove();
    selectionError = null;
    // A failed run is about files still waiting for a receipt; with none left its error would blame good receipts.
    if (items.length === 0 || (stampError && items.every((i) => i.proof))) {
      lastCalendars = null;
      stampError = null;
    }
  }

  function removeAll(): void {
    if (stamping) return;
    // This button sits next to the one that saves the receipts.
    const n = items.filter(unsaved).length;
    if (n > 0 && !confirm(t('stamp.confirmRemoveAll', { n }))) return;
    // Empty the queue first so that aborting a running file cannot start a waiting one.
    pending.length = 0;
    for (const it of items.slice()) {
      it.abort.abort();
      drop(it);
    }
    refreshActions();
    root.querySelector<HTMLElement>('#stamp-file')?.focus();
  }

  function acknowledgeAll(value: boolean): void {
    if (stamping) return;
    for (const it of items.filter(needsAck)) {
      it.ackHidden = value;
      refreshItem(it);
    }
    refreshActions();
  }

  async function zipCleaned(): Promise<void> {
    if (zipping) return;
    const picked = items.flatMap((it) => {
      const c = cleanedOf(it);
      return c && !it.busy && !it.error ? [{ it, c, name: it.copyName! }] : [];
    });
    zipping = true;
    zipError = null;
    refreshActions();
    try {
      const entries = await Promise.all(picked.map(async ({ c, name }) => ({ name, data: new Uint8Array(await c.output.arrayBuffer()) })));
      // Building the archive blocks the page; let the busy label paint first.
      await new Promise((resolve) => setTimeout(resolve, 30));
      // A file removed, re-processed or renamed meanwhile makes the archive stale.
      if (picked.every(({ it, c, name }) => items.includes(it) && it.outcome === c && it.copyName === name)) {
        saveZip('unaltered-cleaned.zip', entries);
        for (const { it } of picked) {
          it.downloadedCleaned = true;
          refreshItem(it);
        }
      } else {
        zipError = 'stamp.zipChanged';
      }
    } catch {
      zipError = 'stamp.zipFailed';
    }
    zipping = false;
    refreshActions();
  }

  function zipReceipts(): void {
    // Cleaned copies first: their names are already unique and must stay as downloaded.
    const stamped = items.filter((it) => it.proof).sort((a, b) => Number(!a.copyName) - Number(!b.copyName));
    const names = uniqueNames(stamped.map(receiptFor), '.ots');
    try {
      saveZip('unaltered-receipts.zip', stamped.map((it, i) => ({ name: names[i]!, data: it.proof! })));
      stamped.forEach((it) => (it.downloadedReceipt = true));
      zipError = null;
    } catch {
      zipError = 'stamp.zipFailed';
    }
    refreshActions();
  }

  function remove(it: Item): void {
    if (stamping || !items.includes(it) || !mayDiscard(it)) return;
    const hadFocus = it.card.contains(document.activeElement);
    it.abort.abort();
    if (it.queued) pending.splice(pending.indexOf(it), 1);
    drop(it);
    refreshActions();
    // The removed control cannot keep keyboard focus. Use a stable picker rather than another row's Remove.
    if (hadFocus) root.querySelector<HTMLElement>('#stamp-file')?.focus();
  }

  function add(files: File[]): void {
    if (files.length === 0) return;
    // Keep an in-flight Merkle batch stable and reject the whole addition rather than silently truncating it.
    selectionError = stamping ? 'stamp.batchBusy' : files.length > MAX_STAMP_FILES - items.length ? 'stamp.batchLimit' : null;
    if (selectionError) {
      refreshActions();
      return;
    }
    for (const file of files) {
      const it: Item = {
        id: nextId++,
        file,
        kind: 'other',
        strip: true,
        outcome: null,
        copyName: null,
        hash: null,
        progress: 0,
        busy: true,
        toggled: false,
        queued: true,
        error: null,
        downloadedCleaned: false,
        ackHidden: false,
        ackOrientation: false,
        proof: null,
        downloadedReceipt: false,
        certificate: null,
        label: '',
        savedToList: null,
        abort: new AbortController(),
        card: el('div', { class: 'card item', role: 'listitem', tabindex: '-1' }),
      };
      items.push(it);
      list.appendChild(it.card);
      enqueue(it);
    }
    refreshActions();
  }

  async function createReceipt(byPointer: boolean): Promise<void> {
    // Files that already have a receipt keep it: the user may have downloaded it.
    const submitted = items.filter((i) => !i.proof);
    if (stamping || submitted.length === 0 || !submitted.every(ready)) return;
    // The pressed button is about to be disabled, which would drop focus to the page (WCAG 2.4.3).
    let held = actions.contains(document.activeElement);
    stamping = true;
    stampError = null;
    lastCalendars = null;
    stampAbort = new AbortController();
    if (held) result.focus({ preventScroll: true });
    refreshActions();
    items.forEach(refreshItem);
    try {
      const digests = submitted.map((i) => i.hash!.digest);
      const cfg = stampConfigFromSettings(stampAbort.signal);
      const r = await stampBatch(digests, cfg);
      lastCalendars = r.calendars;
      submitted.forEach((it, i) => (it.proof = r.proofs[i]!));
      announce(t('stamp.done'), root);
    } catch (e) {
      if (!isAbort(e)) {
        stampError = safeMessage(e);
        lastCalendars = calendarsOf(e) ?? null;
      }
    }
    held ||= actions.contains(document.activeElement); // the user may have gone to Cancel
    stamping = false;
    stampAbort = null;
    if (selectionError === 'stamp.batchBusy') selectionError = null;
    items.forEach(refreshItem);
    refreshActions();
    // A new receipt exists only here, so the next key press should reach it; without one, the start button again.
    const target = submitted[0]!.card.querySelector<HTMLElement>('[data-key="receipt"]') ?? actions.querySelector<HTMLElement>('.primary');
    // Someone who clicked sees where they are, and the page must not jump away from there.
    if (held && !movedOn()) target?.focus({ preventScroll: byPointer });
  }

  // Never pull back someone who went elsewhere during the run.
  function movedOn(): boolean {
    const at = document.activeElement;
    return !!at && at.isConnected && at !== document.body && !result.contains(at) && !actions.contains(at);
  }

  function refreshBulk(): void {
    const kids: (Node | null)[] = [];
    const busy = items.some((i) => i.busy);
    const readyCount = items.filter((i) => i.proof || ready(i)).length;
    const allReady = readyCount === items.length;
    if (items.length > 1) {
      const summary = t('stamp.readySummary', { n: readyCount, m: items.length });
      kids.push(el('p', { class: 'muted' }, summary));
      // Speak when processing settles or the last step is done, not on every file or checkbox.
      if (!busy && !stamping && (wasBusy || (allReady && !wasAllReady))) announce(summary, root);
    }
    wasBusy = busy;
    wasAllReady = !busy && allReady;

    const unacked = items.filter(needsAck);
    if (unacked.length > 1) {
      kids.push(
        el(
          'label',
          { class: 'check' },
          el('input', { type: 'checkbox', id: 'stamp-ack-all', checked: unacked.every((i) => i.ackHidden), disabled: stamping, onchange: (e: Event) => acknowledgeAll((e.target as HTMLInputElement).checked) }),
          el('span', {}, t('stamp.ackAll', { n: unacked.length })),
        ),
      );
    }

    const copies = items.flatMap((it) => {
      const c = cleanedOf(it);
      return c && !it.busy && !it.error ? [c.output.size] : [];
    });
    const proofs = items.flatMap((it) => (it.proof ? [it.proof.length] : []));
    const bundles: [number[], string, string, () => void][] = [
      [copies, 'stamp-zip-cleaned', t(zipping ? 'stamp.zipWorking' : 'stamp.zipCleaned'), () => void zipCleaned()],
      [proofs, 'stamp-zip-receipts', t('stamp.zipReceipts'), zipReceipts],
    ];
    for (const [sizes, id, label, run] of bundles) {
      if (sizes.length < 2) continue;
      kids.push(tooLargeToBundle(sizes) ? el('p', { class: 'muted' }, t('stamp.zipTooLarge', { max: formatBytes(MAX_BUNDLE_BYTES) })) : bundleButton(id, label, run));
    }
    if (items.length > 1) kids.push(bundleButton('stamp-remove-all', t('stamp.removeAll'), removeAll, stamping));
    setChildren(bulk, ...kids);

    // Rebuilt only when the message changes, so that unrelated steps do not repeat the alert.
    const message = zipError ? t(zipError) : '';
    if (message !== shownZipError) {
      shownZipError = message;
      setChildren(zipNotice, message ? el('p', { class: 'error', role: 'alert' }, message) : null);
    }
  }

  function refreshActions(): void {
    guardUnsaved();
    setChildren(selectionNotice, selectionError ? el('p', { class: 'error', role: 'alert' }, t(selectionError, { max: MAX_STAMP_FILES })) : null);
    refreshBulk();
    // Adding, removing or re-processing one file can create or resolve a clash on another card.
    for (const it of items) if (nameClash(it) !== !!it.card.querySelector('.name-clash')) refreshItem(it);
    const unstamped = items.filter((i) => !i.proof);
    const allReady = unstamped.every(ready);
    const kids: (Node | null)[] = [];
    if (unstamped.length > 0) {
      kids.push(
        el(
          'button',
          { type: 'button', class: 'button primary big', disabled: !allReady || stamping, onclick: (e: Event) => void createReceipt((e as MouseEvent).detail > 0) },
          stamping ? t('stamp.creating') : unstamped.length > 1 ? t('stamp.createMany', { n: unstamped.length }) : t('stamp.create'),
        ),
      );
      if (stamping) kids.push(el('button', { type: 'button', class: 'button', onclick: () => stampAbort?.abort() }, t('common.cancel')));
      if (!allReady && !stamping) kids.push(el('p', { class: 'muted' }, !unstamped.some((i) => i.error) ? t('stamp.completeSteps') : unstamped.some((i) => i.error && i.error.kind !== 'rejected') ? t('stamp.fixErrorsRetry') : t('stamp.fixErrors')));
    }
    setChildren(actions, ...kids);
    refreshResult();
  }

  function refreshResult(): void {
    const stamped = items.length - items.filter((i) => !i.proof).length;
    // This is a live region: rebuild it only when its content changes, so unrelated steps are not read out again.
    const signature = JSON.stringify([t('stamp.title'), stampError, lastCalendars, stamped, items.length]);
    if (signature === shownResult) return;
    shownResult = signature;

    const res: (Node | null)[] = [];
    if (stampError) res.push(el('p', { class: 'error', role: 'alert' }, coreText(stampError)));
    if (lastCalendars) {
      const ok = lastCalendars.filter((c) => c.ok).length;
      if (!stampError && ok < lastCalendars.length) res.push(el('p', { class: 'notice' }, t('stamp.calendarsPartial', { ok, total: lastCalendars.length })));
      res.push(
        el(
          'ul',
          { class: 'calendars' },
          ...lastCalendars.map((c) => el('li', {}, `${c.ok ? '✔' : '✖'} ${new URL(c.url).host}${c.error ? ` – ${coreText(c.error)}` : ''}`)),
        ),
      );
    }
    if (stamped > 0) {
      res.push(
        el(
          'div',
          { class: 'notice pending', role: 'status' },
          el('p', {}, el('strong', {}, t('stamp.pendingTitle')), ' ', t('stamp.pendingBody')),
          stamped < items.length ? el('p', {}, t('stamp.partialReceipts', { n: stamped, m: items.length })) : null,
          el('p', {}, el('strong', {}, t('stamp.keepTitle')), ' ', t('stamp.keepBody')),
          el('p', { class: 'muted' }, t('copy.visibleToServers')),
        ),
      );
    }
    setChildren(result, ...res);
  }

  function essentialGuides(): HTMLElement {
    const guides = el('aside', { class: 'essential-guides', 'aria-label': t('guide.start.title') });
    const entries: readonly [string, string, string, string][] = [
      ['guide.start.title', 'guide.start.one', 'guide.start.two', 'guide.start.three'],
      ['guide.status.title', 'guide.status.pending', 'guide.status.verified', 'guide.status.other'],
      ['guide.backup.title', 'guide.backup.file', 'guide.backup.receipt', 'guide.backup.copies'],
    ];
    for (const [heading, first, second, third] of entries) {
      const details = el('details', { class: 'essential-guide' },
        el('summary', {}, t(heading as Parameters<typeof t>[0])),
        el('ol', {},
          el('li', {}, t(first as Parameters<typeof t>[0])),
          el('li', {}, t(second as Parameters<typeof t>[0])),
          el('li', {}, t(third as Parameters<typeof t>[0])),
        ),
      );
      guides.appendChild(details);
    }
    return guides;
  }

  function renderFrame(): void {
    setChildren(
      root,
      el('h2', { id: 'stamp-h', tabindex: -1 }, t('stamp.title')),
      el('p', { class: 'lead' }, t('copy.stays')),
      el('p', {}, t('copy.notTrue')),
      dropZone({ id: 'stamp-file', label: t('stamp.drop'), hint: t('stamp.dropHint', { max: MAX_STAMP_FILES }), help: t('help.stampFiles'), multiple: true, onFiles: add }),
      selectionNotice,
      list,
      bulk,
      zipNotice,
      actions,
      result,
      el('p', { class: 'muted' }, t('copy.visibleToServers')),
      essentialGuides(),
    );
  }

  // Focus moves to another control while Enter may still be down; its key repeat must not press that one too.
  root.addEventListener('keydown', (e) => {
    if (e.repeat && e.key === 'Enter') e.preventDefault();
  });
  renderFrame();
  refreshActions();
  return {
    relabel() {
      renderFrame();
      items.forEach(refreshItem);
      refreshActions();
    },
    refreshSaveRows() {
      const on = isEnabled();
      const listed = new Set(loadReceipts().map((r) => r.digestHex));
      for (const it of items) {
        if (!it.proof) continue;
        // Settings can delete what a card says it saved.
        const gone = !!it.savedToList && !listed.has(it.hash!.hex);
        if (gone) it.savedToList = null;
        if (gone || !!it.card.querySelector('.label-row') !== on) refreshItem(it);
      }
    },
  };
}
