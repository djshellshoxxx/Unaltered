// Receipt upgrade (FR-6): one receipt, or a whole batch from one stamp run. Upgrading never verifies anything.
import { safeMessage, isAbort, UnalteredError } from '../../core/errors';
import { createUpgradeSession, isBuiltInCalendar, MAX_STAMP_FILES, upgrade, type CalendarResult, type UpgradeResult, type UpgradeSession } from '../../core/ots/calendar';
import { parseProof } from '../../core/ots/codec';
import type { CalendarLiveness } from '../../core/ots/liveness';
import { LIMITS } from '../../core/ots/types';
import { createStoredZip, uniqueNames } from '../../core/reports/stored-zip';
import { coreText } from '../core-text';
import { dropZone, el, formatBytes, setChildren, type Child } from '../dom';
import { downloadLink, revokeOwner, upgradedName } from '../download';
import { focusOn, ignoreRepeat, settleFocus, waitAt } from '../run-focus';
import { stampConfigFromSettings } from '../state';
import { t } from '../strings';
import { referenceUpgradeInstructions } from './about';

type ItemStatus = 'added' | 'present' | 'pending' | 'unanswered' | 'failed' | 'off' | 'unknown' | 'unreadable' | 'invalid';
interface Item {
  fileName: string;
  status: ItemStatus;
  result?: UpgradeResult;
  /** Raw English core message; translated when rendered. */
  message?: string;
}
interface BatchRun {
  kind: 'batch';
  total: number;
  items: Item[];
  /** running: still working; done: every receipt was tried; cancelled: stopped early, finished results kept. */
  state: 'running' | 'done' | 'cancelled';
  /** Built once when the run ends so re-rendering keeps the same download. */
  zip: Uint8Array | null;
}
type Shown =
  | { kind: 'working' }
  | { kind: 'upgraded'; result: UpgradeResult; fileName: string }
  | { kind: 'error'; message: string }
  | BatchRun
  | null;

export interface UpgradePanel {
  root: HTMLElement;
  relabel(): void;
}

/** Re-upgrading "a.upgraded.ots" keeps that name, so batch verification can still pair it with "a". */
const outputName = (receiptFileName: string): string => upgradedName(receiptFileName.replace(/\.upgraded\.ots$/i, '.ots'));

async function upgradeOne(file: File, signal: AbortSignal, session: UpgradeSession): Promise<UpgradeResult> {
  if (file.size > LIMITS.maxInputBytes) throw new UnalteredError('PROOF_TOO_LARGE', 'The receipt file is too large.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (signal.aborted) throw new UnalteredError('ABORTED', 'Cancelled.');
  parseProof(bytes);
  // ADR-014: an unreadable pending lookup is followed by one fixed public canary per calendar (no user data).
  return upgrade(bytes, { ...stampConfigFromSettings(), signal, liveness: true, session });
}

function statusOf(r: UpgradeResult): ItemStatus {
  if (r.status === 'bitcoin-confirmed') return r.bitcoinAdded ? 'added' : 'present';
  if (r.calendars.some((c) => c.unreadable)) return 'unanswered';
  if (r.calendars.some((c) => !c.ok)) return 'failed';
  // An asked calendar gives the answer; the notes on the row name any that were skipped.
  if (r.calendars.length > 0) return 'pending';
  // Skipped calendars are either built in and switched off in Settings, or ones this app never contacts.
  if (r.unknownCalendars.some(isBuiltInCalendar)) return 'off';
  return r.unknownCalendars.length > 0 ? 'unknown' : 'pending';
}

function skippedNotes(r: UpgradeResult): (HTMLElement | null)[] {
  // A receipt with Bitcoin data needs no further calendar, so switching one on would not help it.
  const off = r.status === 'bitcoin-confirmed' ? [] : r.unknownCalendars.filter(isBuiltInCalendar);
  const unknown = r.unknownCalendars.filter((url) => !isBuiltInCalendar(url));
  return [
    off.length > 0 ? el('p', { class: 'warn' }, t('upgrade.switchedOff', { hosts: off.join(', ') })) : null,
    unknown.length > 0 ? el('p', { class: 'warn' }, t('upgrade.unknownCalendar', { hosts: unknown.join(', ') })) : null,
  ];
}

/** The output name can equal the input name, so "keep both" then needs a second folder. */
const reusesName = (r: UpgradeResult, fileName: string): boolean => r.changed && outputName(fileName).toLowerCase() === fileName.toLowerCase();

export function createUpgradePanel(): UpgradePanel {
  let files: File[] = [];
  let tooMany = false;
  let generation = 0;
  let abort: AbortController | null = null;
  let shown: Shown = null;
  // The progress line and list of a running batch are appended to, so a screen reader hears only what is new.
  let live: { progress: HTMLElement; list: HTMLElement } | null = null;

  const inputs = el('div', { class: 'inputs' });
  const actions = el('div', { class: 'actions' });
  const out = el('div', { class: 'upgrade-result', 'aria-live': 'polite' });
  const heading = el('h3', {});
  const intro = el('p', {});
  const root = el('section', { class: 'upgrade-panel' }, heading, intro, inputs, actions, out);

  function show(next: Shown): void {
    if (next !== shown) revokeOwner(out);
    shown = next;
    live = null;
    setChildren(out, ...render(next));
  }

  function reset(): void {
    generation++;
    abort?.abort();
    abort = null;
    show(null);
  }

  function renderControls(): void {
    const size = files.reduce((sum, f) => sum + f.size, 0);
    heading.textContent = t('upgrade.title');
    intro.textContent = t('upgrade.intro');
    setChildren(
      inputs,
      dropZone({ id: 'upgrade-receipt', label: t('upgrade.drop'), hint: t('verify.dropReceiptHint'), help: t('help.upgradeReceipt'), accept: '.ots', multiple: true,
        onFiles: (chosen) => {
          reset();
          tooMany = chosen.length > MAX_STAMP_FILES;
          files = tooMany ? [] : chosen;
          renderControls();
        } }),
      tooMany ? el('p', { class: 'error', role: 'alert' }, t('upgrade.tooMany', { max: MAX_STAMP_FILES })) : null,
      files.length === 1 ? el('p', { class: 'picked' }, `${files[0]!.name} · ${formatBytes(files[0]!.size)}`) : null,
      files.length > 1 ? el('p', { class: 'picked' }, t('upgrade.picked', { count: files.length, size: formatBytes(size) })) : null,
    );
    setChildren(actions,
      el('button', { id: 'upgrade-run', type: 'button', class: 'button primary', disabled: !files.length || abort !== null, onclick: () => void run(), onkeydown: ignoreRepeat }, t('upgrade.run')),
      abort ? el('button', { id: 'upgrade-cancel', type: 'button', class: 'button', onclick: cancel }, t('common.cancel')) : null,
    );
  }

  function cancel(): void {
    const running = shown?.kind === 'batch' ? shown : null;
    if (!running) {
      reset();
    } else {
      generation++;
      abort?.abort();
      abort = null;
      running.state = 'cancelled';
      finish(running);
    }
    renderControls();
    settleFocus(actions.querySelector('#upgrade-run'), {}, out);
  }

  async function run(): Promise<void> {
    if (!files.length || abort) return;
    const selected = [...files];
    const controller = new AbortController();
    abort = controller;
    const operation = ++generation;
    const current = (): boolean => operation === generation && !controller.signal.aborted && out.isConnected;
    // One session per run: receipts stamped together share a Merkle tip, so equal lookups are sent once.
    const session = createUpgradeSession();
    const batch: BatchRun | null = selected.length > 1 ? { kind: 'batch', total: selected.length, items: [], state: 'running', zip: null } : null;
    const held = focusOn(actions);
    show(batch ?? { kind: 'working' });
    if (held) waitAt(out, held);
    renderControls();
    try {
      if (!batch) {
        const result = await upgradeOne(selected[0]!, controller.signal, session);
        if (current()) show({ kind: 'upgraded', result, fileName: selected[0]!.name });
        return;
      }
      for (const file of selected) {
        let item: Item;
        try {
          const result = await upgradeOne(file, controller.signal, session);
          item = { fileName: file.name, status: statusOf(result), result };
        } catch (e) {
          if (isAbort(e)) throw e;
          // A damaged receipt must not stop the others.
          item = { fileName: file.name, status: e instanceof UnalteredError && e.code.startsWith('PROOF_') ? 'invalid' : 'unreadable', message: safeMessage(e) };
        }
        if (!current()) return;
        batch.items.push(item);
        // A language switch rebuilds these nodes, so look them up after every receipt.
        if (live) {
          live.list.appendChild(renderItem(item, batch.items.length - 1));
          live.progress.textContent = progressText(batch);
        }
      }
      batch.state = 'done';
      finish(batch);
    } catch (e) {
      if (current()) show(isAbort(e) ? null : { kind: 'error', message: safeMessage(e) });
    } finally {
      if (current()) {
        abort = null;
        const waiting = focusOn(actions) ?? held;
        renderControls();
        // A batch answers in its progress line, one receipt in its notice; an error leaves neither.
        settleFocus(out.querySelector('.upgrade-progress') ?? out.querySelector('.notice') ?? actions.querySelector('#upgrade-run'), waiting, out);
      }
    }
  }

  function finish(batch: BatchRun): void {
    const changed = batch.items.filter((i) => i.result?.changed);
    if (changed.length > 1) {
      const names = uniqueNames(changed.map((i) => outputName(i.fileName)), '.upgraded.ots');
      batch.zip = createStoredZip(changed.map((i, n) => ({ name: names[n]!, data: i.result!.ots })));
    }
    if (!live) return show(batch);
    // Keep the rows in place: rebuilding them inside the live region would read every receipt out again.
    live.progress.textContent = progressText(batch);
    for (const node of batchSummary(batch)) if (node) out.appendChild(node);
    live = null;
  }

  function progressText(b: BatchRun): string {
    if (b.state === 'running') return t('upgrade.progress', { n: Math.min(b.items.length + 1, b.total), m: b.total });
    return t(b.state === 'done' ? 'upgrade.done' : 'upgrade.cancelled', { n: b.items.length, m: b.total });
  }

  function downloadFor(r: UpgradeResult, fileName: string, key: string): HTMLAnchorElement {
    const name = outputName(fileName);
    return downloadLink(t('upgrade.download', { name }), name, r.ots, 'application/octet-stream', undefined, { owner: out, key });
  }

  function renderItem(item: Item, index: number): HTMLElement {
    const r = item.result;
    return el('li', { 'data-status': item.status, 'data-key': String(index) },
      el('strong', { class: 'item-name' }, `${item.fileName}: `),
      el('span', {}, t(`upgrade.status.${item.status}`)),
      item.message ? el('p', { class: 'muted' }, coreText(item.message)) : null,
      // What concerns one receipt stays on its row: with up to 50 of them a shared note would not say which.
      ...(r ? skippedNotes(r) : []),
      r?.calendars.some((c) => !c.ok && !c.unreadable) ? failureList(r.calendars.filter((c) => !c.ok && !c.unreadable)) : null,
      r?.changed ? el('p', { class: 'item-name' }, downloadFor(r, item.fileName, `receipt-${index}`)) : null,
    );
  }

  /** Calendar-level facts, each stated once however many receipts name that calendar. */
  function calendarNotes(results: UpgradeResult[]): (HTMLElement | null)[] {
    const unreadable = results.filter((r) => r.status !== 'bitcoin-confirmed').flatMap((r) => r.calendars).filter((c) => c.unreadable);
    if (unreadable.length === 0) return [];
    const byError = new Map(unreadable.map((c) => [`${c.url} ${c.error}`, c]));
    return [
      el('p', { class: 'notice pending' }, t('upgrade.unreadableBatch')),
      livenessReport(unreadable, true),
      referenceUpgradeInstructions(),
      failureList([...byError.values()]),
    ];
  }

  function failureList(failed: CalendarResult[]): HTMLElement {
    return el('ul', { class: 'calendars' }, ...failed.map((c) => el('li', {}, `✖ ${new URL(c.url).host} – ${coreText(c.error ?? '')}`)));
  }

  /** Per-calendar canary hints (ADR-014). Not notices: they describe the calendar, never this receipt. */
  function livenessReport(calendars: CalendarResult[], batch = false): HTMLElement | null {
    const byUrl = new Map<string, CalendarLiveness>();
    for (const c of calendars) if (c.liveness && !byUrl.has(c.url)) byUrl.set(c.url, c.liveness);
    if (byUrl.size === 0) return null;
    return el('div', { class: 'upgrade-liveness' },
      el('p', {}, t('upgrade.liveness.intro')),
      // Calendar replies settle in any order; list hosts alphabetically so the report is stable.
      el('ul', {}, ...[...byUrl].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([url, state]) => el('li', { 'data-liveness': state },
        t(batch && state === 'reachable' ? 'upgrade.liveness.reachableBatch' : `upgrade.liveness.${state}`, { host: new URL(url).host })))));
  }

  function render(next: Shown): Child[] {
    if (!next) return [];
    if (next.kind === 'working') return [el('p', { role: 'status' }, t('verify.working'))];
    if (next.kind === 'error') return [el('p', { class: 'error', role: 'alert' }, coreText(next.message))];
    if (next.kind === 'batch') return renderBatch(next);
    const r = next.result;
    const kids: Child[] = [];
    if (r.status === 'bitcoin-confirmed') {
      kids.push(el('p', { class: 'notice warn', role: 'status' }, t(r.bitcoinAdded ? 'upgrade.confirmed' : 'upgrade.alreadyConfirmed')));
    } else {
      // Without a single request "not confirmed yet" is not known, and waiting alone cannot help.
      const notAsked = r.calendars.length === 0 && r.unknownCalendars.length > 0;
      kids.push(el('p', { class: 'notice pending', role: 'status' }, t(notAsked ? `upgrade.status.${statusOf(r)}` : 'upgrade.stillPending')));
    }
    if (r.status !== 'bitcoin-confirmed' && r.calendars.some((c) => c.unreadable)) {
      kids.push(el('p', { class: 'notice pending' }, t('upgrade.unreadable')), livenessReport(r.calendars.filter((c) => c.unreadable)), referenceUpgradeInstructions());
    }
    if (r.changed) {
      kids.push(
        el('p', { class: 'item-name' }, downloadFor(r, next.fileName, 'receipt')),
        el('p', { class: 'muted' }, t(reusesName(r, next.fileName) ? 'upgrade.sameName' : 'upgrade.newFile')),
      );
    }
    kids.push(...skippedNotes(r));
    const failed = r.calendars.filter((c) => !c.ok);
    if (failed.length > 0) kids.push(failureList(failed));
    return kids;
  }

  function renderBatch(b: BatchRun): Child[] {
    const progress = el('p', { role: 'status', class: 'upgrade-progress' }, progressText(b));
    const list = el('ul', { class: 'upgrade-items result-list' }, ...b.items.map(renderItem));
    if (b.state === 'running') {
      live = { progress, list };
      return [progress, list];
    }
    return [progress, list, ...batchSummary(b)];
  }

  /** What follows the rows once a run has ended. */
  function batchSummary(b: BatchRun): (HTMLElement | null)[] {
    const results = b.items.flatMap((i) => (i.result ? [i.result] : []));
    const changed = results.filter((r) => r.changed).length;
    const sameName = b.items.some((i) => i.result && reusesName(i.result, i.fileName));
    return [
      b.zip ? el('p', {}, downloadLink(t('upgrade.zip', { count: changed }), 'unaltered-upgraded-receipts.zip', b.zip, 'application/zip', undefined, { owner: out, key: 'zip' })) : null,
      changed > 0 ? el('p', { class: 'muted' }, t(sameName ? 'upgrade.sameName' : 'upgrade.newFiles')) : null,
      ...calendarNotes(results),
      results.length > 0 ? el('p', { class: 'muted' }, t('upgrade.notVerification')) : null,
    ];
  }

  renderControls();

  return {
    root,
    relabel() {
      renderControls();
      live = null;
      setChildren(out, ...render(shown));
    },
  };
}
