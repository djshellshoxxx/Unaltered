import { recoverReceiptFrames } from '../core/archive/frames';
import { certificateProgress, printedPage, symbolRanges } from '../core/archive/qr-collect';
import { scanQrImage } from '../core/archive/qr-scan';
import { MAX_QR_IMAGE_BYTES } from '../core/archive/qr-image';
import { parseProof } from '../core/ots/codec';
import { isAbort } from '../core/errors';
import { dropZone, el, setChildren } from './dom';
import { downloadLink, revokeOwner } from './download';
import { archiveText as t } from './archive-strings';
import { focusOn, ignoreRepeat, settleFocus, waitAt } from './run-focus';

const MAX_FILES = 64;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_FRAMES = 4096;
const ACCEPT = '.png,.jpg,.jpeg,.bin,image/png,image/jpeg';

/** One chosen file and what was read from it. Decoded frames are kept so later additions never rescan or lose them. */
interface Entry {
  key: number;
  file: File;
  state: 'waiting' | 'reading' | 'done' | 'empty' | 'unreadable' | 'pdf' | 'size';
  frames: Uint8Array[];
}

const usable = (file: File): boolean => file.size > 0 && file.size <= MAX_QR_IMAGE_BYTES;
const entryFor = (file: File, key: number): Entry => ({
  key, file, frames: [],
  state: /\.pdf$/i.test(file.name) ? 'pdf' : usable(file) ? 'waiting' : 'size',
});

async function readFrames(file: File, signal: AbortSignal): Promise<Uint8Array[]> {
  // An image without any QR symbol (such as the printed appendix) yields an empty list, not an error.
  if (!/\.bin$/i.test(file.name)) return scanQrImage(file, signal);
  if (file.size < 81 || file.size > 2953) throw new Error('Invalid frame');
  return [new Uint8Array(await file.arrayBuffer())];
}

/** Scans stay local. List changes and cancellation terminate the active decoder worker. */
export function archivalRecoveryPanel(): { root: HTMLElement; relabel(): void; dispose(): void } {
  let entries: Entry[] = [];
  let nextKey = 0;
  let generation = 0;
  let controller: AbortController | null = null;
  let recovered: { bytes: Uint8Array; name: string } | null = null;
  const root = el('section', { class: 'archival-recovery' });
  const label = document.createTextNode(t('archive.scanInput'));
  const moreLabel = document.createTextNode(t('archive.addMore'));
  const status = el('p', { role: 'status' }, t('archive.scanHint'));
  const result = el('div', { class: 'actions' });
  const heading = el('h3', {}, t('archive.recoveryTitle'));
  const intro = el('p', { class: 'muted' }, t('archive.recoveryIntro'));
  const list = el('ul', { class: 'archival-files' });
  const progress = el('progress', { class: 'archival-progress', max: 1, value: 0, hidden: true, 'aria-label': t('archive.progress') });
  let shown: Parameters<typeof t> = ['archive.scanHint'];
  let recoveredLink: HTMLAnchorElement | null = null;
  let verifyButton: HTMLButtonElement | null = null;
  const show = (...message: Parameters<typeof t>): void => { shown = message; status.textContent = t(...shown); };

  const clearResult = (): void => {
    revokeOwner(root);
    setChildren(result);
    recovered = null; recoveredLink = null; verifyButton = null;
  };
  const stopWork = (): void => {
    generation++; controller?.abort(); controller = null;
    for (const entry of entries) if (entry.state === 'reading') entry.state = 'waiting';
  };

  const run = el('button', { type: 'button', class: 'button', disabled: true, onclick: () => { void recover(); }, onkeydown: ignoreRepeat }, t('archive.recover'));
  const stop = el('button', { type: 'button', class: 'button', disabled: true, onclick: () => {
    stopWork(); clearResult(); render(); show('archive.cancelled');
    settleFocus(run, {}, status, stop);
  } }, t('archive.cancelScan'));
  const reset = el('button', { type: 'button', class: 'button', hidden: true, onclick: () => { replace([]); primary.querySelector('input')?.focus(); } }, t('archive.startOver'));
  const primary = dropZone({ id: 'archive-scans', multiple: true, accept: ACCEPT, label,
    onFiles: files => { replace(files); }, onClear: () => { replace([]); } });
  const more = dropZone({ id: 'archive-more', multiple: true, accept: ACCEPT, label: moreLabel, onFiles: files => { add(files); } });

  function describe(entry: Entry): string {
    if (entry.state !== 'done') return t(`archive.file.${entry.state}`);
    return certificateProgress([entry.frames])!.map(c => t('archive.file.done',
      { symbols: symbolRanges(c.present), total: c.total, id: c.id })).join('; ');
  }
  function renderList(): void {
    setChildren(list, ...entries.map(entry => el('li', { 'data-key': entry.key },
      el('span', { class: 'archival-file-name' }, entry.file.name), ' – ', el('span', {}, describe(entry)), ' ',
      el('button', { type: 'button', class: 'button small', 'aria-label': t('archive.removeFile', { name: entry.file.name }),
        onclick: () => { remove(entry); } }, t('archive.remove')))));
  }
  function render(): void {
    const hadFocus = primary.contains(document.activeElement);
    const filled = entries.length > 0;
    renderList();
    primary.hidden = filled;
    more.hidden = !filled;
    reset.hidden = !filled;
    run.disabled = !filled || controller !== null;
    stop.disabled = controller === null;
    progress.hidden = controller === null;
    if (hadFocus && filled) run.focus();
  }

  /** Too many files or bytes: refuse the whole change and keep what is already there. */
  function fits(next: readonly Entry[]): boolean {
    const bytes = next.reduce((sum, entry) => sum + (usable(entry.file) ? entry.file.size : 0), 0);
    return next.length <= MAX_FILES && bytes <= MAX_TOTAL_BYTES;
  }
  function apply(next: Entry[]): void {
    // A refused change must not disturb the running scan or a recovered receipt.
    if (!fits(next)) { show('archive.scanLimit'); return; }
    stopWork(); clearResult();
    entries = next;
    render();
    if (entries.length) show('archive.selected', { count: entries.length });
    else show('archive.scanHint');
  }
  function replace(files: File[]): void { apply(files.map(file => entryFor(file, nextKey++))); }
  function add(files: File[]): void {
    const same = (a: File, b: File): boolean => a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;
    const fresh = files.filter(file => !entries.some(entry => same(entry.file, file)));
    if (!fresh.length) { show('archive.duplicate'); return; }
    apply([...entries, ...fresh.map(file => entryFor(file, nextKey++))]);
  }
  function remove(entry: Entry): void {
    apply(entries.filter(other => other !== entry));
    // The pressed button no longer exists; keep keyboard users inside the panel.
    if (entries.length) run.focus(); else primary.querySelector('input')?.focus();
  }

  /** A few names are enough to find the files; a long list would bury the message. */
  function fileNames(positions: readonly number[]): string {
    const names = positions.slice(0, 4).map(i => entries[i]!.file.name);
    return names.join(', ') + (positions.length > names.length ? ', …' : '');
  }

  /** Explain why the collected symbols do not yet make one certificate. Null when a full set is present. */
  function shortfall(): Parameters<typeof t> | null {
    const found = certificateProgress(entries.map(entry => entry.frames));
    if (!found?.length) return ['archive.noSymbols'];
    if (found.length > 1) {
      const ids = [...new Set(found.map(c => c.id))];
      // One identifier with differing totals is one receipt printed twice, not a foreign certificate.
      if (ids.length === 1 && new Set(found.map(c => c.total)).size > 1) {
        // Language-neutral entries, so switching language relabels the whole message.
        const printings = found.map(c => `${c.total} QR: ${fileNames(c.sources)}`).join('; ');
        return ['archive.layouts', { printings }];
      }
      return ['archive.mixed', { ids: ids.join(', ') }];
    }
    const only = found[0]!;
    if (only.conflicting.length) {
      return ['archive.conflict', { symbols: symbolRanges(only.conflicting), files: fileNames(only.conflictSources) }];
    }
    if (!only.missing.length) return null;
    const pages = [...new Set(only.missing.map(printedPage))];
    return ['archive.missing', { have: only.present.length, total: only.total, missing: symbolRanges(only.missing),
      pages: pages.join(', ') }];
  }

  async function recover(): Promise<void> {
    if (controller || !entries.length) return;
    const owned = new AbortController(); controller = owned;
    const operation = ++generation;
    const current = (): boolean => operation === generation && !owned.signal.aborted && root.isConnected;
    // Unreadable files are tried again; everything already decoded is reused.
    const pending = entries.filter(entry => entry.state === 'waiting' || entry.state === 'unreadable');
    clearResult();
    progress.max = Math.max(1, pending.length); progress.value = 0;
    // The status line says how the run goes and ends, so a keyboard user waits there.
    const held = focusOn(run, stop, reset);
    if (held) waitAt(status, held);
    render();
    try {
      for (const [index, entry] of pending.entries()) {
        entry.state = 'reading'; renderList();
        // A refusal shown during the run stays readable until the run ends; the progress bar still moves.
        if (index === 0 || shown[0] === 'archive.scanning') show('archive.scanning', { index: index + 1, total: pending.length });
        try {
          const frames = await readFrames(entry.file, owned.signal);
          if (!current()) return;
          const valid = certificateProgress([frames]) !== null;
          entry.frames = valid ? frames : [];
          entry.state = !valid ? 'unreadable' : frames.length ? 'done' : 'empty';
        } catch (error) {
          if (!current()) return;
          if (isAbort(error)) throw error;
          entry.state = 'unreadable';
        }
        progress.value = index + 1;
      }
      const frames = entries.flatMap(entry => entry.frames);
      if (frames.length > MAX_FRAMES) throw new Error('Too many frames');
      const problem = shortfall();
      if (problem) { show(...problem); return; }
      const receipt = await recoverReceiptFrames(frames);
      // A complete transport is not necessarily a standard OTS receipt. Validate it before export.
      parseProof(receipt);
      if (!current()) return;
      offer(receipt, `unaltered-recovered-${certificateProgress([frames])![0]!.id}.ots`);
      show('archive.recovered', { bytes: receipt.length });
    } catch (error) {
      if (current()) show(isAbort(error) ? 'archive.cancelled' : 'archive.scanFailed');
    } finally {
      if (operation === generation) {
        controller = null;
        const waiting = focusOn(stop) ?? held;
        render();
        // With a receipt, the download follows the status in Tab order; without one, back to Recover.
        settleFocus(recovered ? status : run, waiting, status, stop);
      }
    }
  }

  function offer(bytes: Uint8Array, name: string): void {
    recovered = { bytes, name };
    recoveredLink = downloadLink(t('archive.downloadRecovered'), name, bytes,
      'application/octet-stream', undefined, { owner: root, key: 'receipt' });
    verifyButton = el('button', { type: 'button', class: 'button', onclick: useInVerify }, t('archive.useInVerify'));
    result.appendChild(recoveredLink);
    result.appendChild(verifyButton);
  }

  /** Hand the bytes to the Verify form exactly as a file picker would. Verification itself stays the user's step. */
  function useInVerify(): void {
    const target = document.getElementById('verify-receipt');
    if (!recovered || !(target instanceof HTMLInputElement)) return;
    const transfer = new DataTransfer();
    transfer.items.add(new File([recovered.bytes as BlobPart], recovered.name, { type: 'application/octet-stream' }));
    target.files = transfer.files;
    target.dispatchEvent(new Event('change'));
    show('archive.loaded', { name: recovered.name });
    // Verify rebuilds its inputs on change, so look the original-file control up again.
    document.getElementById('verify-file')?.focus();
  }

  // A file dropped beside the drop box would otherwise replace the app and lose every decoded symbol.
  const acceptDrag = (event: DragEvent): void => {
    if (event.defaultPrevented || !event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    if (event.type === 'drop') add(Array.from(event.dataTransfer.files));
  };
  root.addEventListener('dragover', acceptDrag);
  root.addEventListener('drop', acceptDrag);

  for (const node of [heading, intro, primary, list, more, run, stop, reset, progress, status, result]) root.appendChild(node);
  render();
  const relabel = (): void => {
    heading.textContent = t('archive.recoveryTitle');
    intro.textContent = t('archive.recoveryIntro');
    label.data = t('archive.scanInput');
    moreLabel.data = t('archive.addMore');
    run.textContent = t('archive.recover');
    stop.textContent = t('archive.cancelScan');
    reset.textContent = t('archive.startOver');
    progress.setAttribute('aria-label', t('archive.progress'));
    renderList();
    status.textContent = t(...shown);
    if (recoveredLink) recoveredLink.textContent = t('archive.downloadRecovered');
    if (verifyButton) verifyButton.textContent = t('archive.useInVerify');
  };
  // Actual teardown owns cancellation and URL cleanup; relabeling never changes the work or its result.
  const dispose = (): void => { stopWork(); entries = []; clearResult(); root.remove(); };
  return { root, relabel, dispose };
}
