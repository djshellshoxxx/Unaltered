// Batch verification (up to 50 files). Inputs are separate from single-file Verify; never match by upload order.
import { awaitAbortable } from '../../core/hash/stream';
import { hashBlob } from '../../core/hash/hasher';
import { safeMessage, UnalteredError } from '../../core/errors';
import { LIMITS } from '../../core/ots/types';
import { verify } from '../../core/ots/verify';
import { planEvidencePairs, type PairProblem } from '../../core/reports/batch-pair';
import { createBatchReportJson, summarizeBatch, type BatchItem } from '../../core/reports/batch-report';
import { verifyBatch, type BatchResult } from '../../core/reports/batch-verify';
import { coreText } from '../core-text';
import { announce, dropZone, el, setChildren } from '../dom';
import { downloadLink, receiptName, revokeOwner, upgradedName } from '../download';
import { focusOn, ignoreRepeat, settleFocus, waitAt } from '../run-focus';
import { verifyConfigFromSettings } from '../state';
import { t } from '../strings';
import { localNodeInstructions } from './about';
import { bodyKey, calendarList, failedSources, ICON, TITLE } from './verify-result';

interface Run {
  kind: 'run';
  phase: 'running' | 'done' | 'cancelled';
  total: number;
  results: BatchResult<BatchItem>[];
  /** progress is null once hashing ends and the Bitcoin sources are being checked. */
  current: { index: number; name: string; progress: number | null };
  /** Kept so the report and a retry never read a file again. */
  digests: Map<string, { digest: Uint8Array; hex: string }>;
  report: Blob | null;
}
type Shown = Run | { kind: 'cancelled' } | { kind: 'pair-error'; problems: PairProblem[] } | { kind: 'error'; message: string } | null;

export interface BatchView {
  root: HTMLElement;
  relabel(): void;
}

// A larger list would not help anyone fix the selection, and the alert reads all of it out.
const MAX_PROBLEMS = 20;

const isReceiptName = (name: string): boolean => /\.ots$/i.test(name);

/** Every name the pairing rules accept for the receipt of `name`. */
const receiptNamesFor = (name: string): string[] =>
  [`${name}.ots`, receiptName(name), `${name}.upgraded.ots`, upgradedName(`${name}.ots`)].filter((n) => n !== name);

/**
 * A mixed selection holds originals and receipts together. Stamping a receipt is allowed, so a .ots file is an
 * original when its own receipt is also selected, or when it was chosen as an original and no file it could be the
 * receipt of is selected with it. A selection of only one sort is left to the input it was given to.
 * `complete` means every original brought its receipt: the selection is a batch of its own.
 */
function splitSelection(selected: File[], into: 'files' | 'receipts'): { files: File[]; receipts: File[]; complete: boolean } | null {
  const names = new Set(selected.map((f) => f.name));
  const expected = new Set(selected.flatMap((f) => receiptNamesFor(f.name)));
  const hasReceipt = (f: File): boolean => receiptNamesFor(f.name).some((n) => names.has(n));
  const isReceipt = (f: File): boolean => isReceiptName(f.name) && !hasReceipt(f) && (into === 'receipts' || expected.has(f.name));
  const receipts = selected.filter(isReceipt);
  const files = selected.filter((f) => !isReceipt(f));
  return receipts.length > 0 && files.length > 0 ? { files, receipts, complete: files.every(hasReceipt) } : null;
}

function problemText(p: PairProblem): string | null {
  switch (p.kind) {
    case 'limit': return t('batch.problem.limit');
    case 'empty': return null;
    case 'ambiguous': return t('batch.problem.ambiguous', { name: p.name, receipts: p.receipts.join(', ') });
    default: return t(`batch.problem.${p.kind}`, { name: p.name });
  }
}

function resultItem(item: BatchResult<BatchItem>): HTMLElement {
  const state = item.status === 'ERROR' ? null : item.status;
  const report = item.status === 'ERROR' ? null : item.report;
  const detail = item.status === 'ERROR' ? item.error : item.status === 'VERIFIED' ? null : item.report.detail;
  const bitcoin = item.status === 'VERIFIED' ? item.report.bitcoin : undefined;
  const calendars = report?.pendingCalendars;
  return el('li', { class: `result result-${state ?? 'INVALID_PROOF'}` },
    el('div', { class: 'result-head' },
      el('span', { class: 'icon', 'aria-hidden': 'true' }, state ? ICON[state] : '✖'),
      el('span', {}, el('strong', {}, `${item.input.fileName}: `), t(state ? TITLE[state] : 'batch.error'))),
    report ? el('p', {}, t(bodyKey(report, false))) : null,
    detail ? el('p', { class: 'muted' }, coreText(detail)) : null,
    bitcoin ? el('p', {}, t('batch.block', { height: bitcoin.height })) : null,
    bitcoin ? el('p', {}, t('verify.d.noLater', { time: bitcoin.blockTimeUtc })) : null,
    bitcoin ? el('p', { class: 'muted' }, `${t('verify.d.sources')}: ${bitcoin.sourcesAgreeing.join(', ')}`) : null,
    calendars?.length ? el('p', { class: 'muted' }, `${t('verify.d.calendars')}: ${calendarList(calendars)}`) : null,
    report ? failedSources(report) : null,
  );
}

export function mountBatch(owner: HTMLElement): BatchView {
  const root = el('section', { class: 'batch-verify' });
  // .wrap breaks long file names, so a narrow screen does not scroll sideways (NFR-8).
  const output = el('div', { class: 'batch-results wrap', 'aria-live': 'polite' });
  const actions = el('div', { class: 'actions' });
  let files: File[] = [];
  let receipts: File[] = [];
  let controller: AbortController | null = null;
  let generation = 0;
  let shown: Shown = null;
  // Kept for the length of a run: progress and new results extend the live region, and rows already read out are
  // not inserted a second time when it ends.
  let frame: { results: Run['results']; head: HTMLElement; trust: HTMLElement; list: HTMLElement; foot: HTMLElement } | null = null;
  let step: HTMLElement | null = null;

  function renderStep(run: Run): void {
    if (!step) return;
    const { index, name, progress } = run.current;
    const label = t('batch.current', { n: index + 1, total: run.total, name });
    setChildren(step, progress === null
      ? el('p', {}, `${label} – ${t('verify.sources')}`)
      : el('label', { class: 'progress-label' }, `${label} – ${t('verify.hashing')}`, el('progress', { max: 1, value: progress })));
  }

  /** FR-8: a confirmed result is never on screen without its trust level, streamed ones included. */
  function renderTrust(run: Run): void {
    if (!frame || frame.trust.firstChild || !run.results.some((r) => r.status === 'VERIFIED')) return;
    setChildren(frame.trust, el('div', { class: 'notice trust' },
      el('p', {}, el('strong', {}, t('verify.trust.title')), ' ', t('verify.trust.l1')),
      el('p', {}, t('verify.trust.l2')),
      el('p', { class: 'muted' }, t('verify.trust.timeCaveat')),
      localNodeInstructions()));
  }

  function renderRun(run: Run): void {
    if (frame?.results !== run.results) {
      frame = { results: run.results, head: el('div', {}), trust: el('div', {}), list: el('ul', {}, ...run.results.map(resultItem)), foot: el('div', {}) };
      setChildren(output, frame.head, frame.trust, frame.list, frame.foot);
    }
    const { head, foot } = frame;
    renderTrust(run);
    if (run.phase === 'running') {
      step = el('div', {});
      renderStep(run);
      setChildren(head, el('p', { role: 'status' }, t('batch.working')), step);
      setChildren(foot);
      return;
    }
    step = null;
    const summary = summarizeBatch(run.results);
    setChildren(head,
      run.phase === 'cancelled' ? el('p', { role: 'status' }, t('batch.cancelled')) : null,
      run.phase === 'cancelled' ? el('p', { class: 'notice warn' }, t('batch.incomplete', { done: run.results.length, total: run.total })) : null,
      el('p', { class: 'batch-summary' }, el('strong', {}, t('batch.summary', summary))),
      summary.pending > 0 ? el('p', { class: 'notice pending' }, t('copy.pendingNotProof')) : null,
    );
    setChildren(foot,
      run.report ? downloadLink(t('batch.download'),
        run.phase === 'done' ? 'unaltered-batch-report.json' : 'unaltered-batch-report-incomplete.json',
        run.report, 'application/json', undefined, { owner: root, key: 'batch-report' }) : null,
      run.phase === 'done' && run.results.some((r) => r.status === 'UNREACHABLE')
        ? el('button', { id: 'batch-retry', type: 'button', class: 'button', onclick: () => void start(run) }, t('verify.tryAgain'))
        : null,
    );
  }

  function show(next: Shown): void {
    if (next !== shown) revokeOwner(root);
    shown = next;
    if (next?.kind === 'run') {
      renderRun(next);
      return;
    }
    frame = step = null;
    if (next === null) setChildren(output);
    else if (next.kind === 'cancelled') setChildren(output, el('p', { role: 'status' }, t('batch.cancelled')));
    else if (next.kind === 'pair-error') {
      const lines = next.problems.map(problemText).filter((line): line is string => line !== null);
      if (lines.length > MAX_PROBLEMS) lines.push(t('batch.problem.more', { n: lines.splice(MAX_PROBLEMS).length }));
      setChildren(output, el('div', { role: 'alert', class: 'error' },
        el('p', {}, t('batch.pairError')),
        lines.length ? el('ul', {}, ...lines.map((line) => el('li', {}, line))) : null));
    } else setChildren(output, el('p', { class: 'error', role: 'alert' }, coreText(next.message)));
  }

  function stop(next: Shown): void {
    generation++;
    controller?.abort();
    controller = null;
    show(next);
  }

  /** Ends a run with what completed. */
  function finish(run: Run, phase: 'done' | 'cancelled'): Run {
    let report: Blob | null = null;
    if (run.results.length > 0) {
      report = new Blob([createBatchReportJson(run.results, (name) => run.digests.get(name)?.hex, run.total)], { type: 'application/json' });
    }
    return { ...run, phase, report };
  }

  let cancel: () => void = () => {};

  function renderActions(): void {
    setChildren(actions,
      el('p', {}, t('batch.selected', { files: files.length, receipts: receipts.length })),
      el('button', { id: 'batch-run', type: 'button', class: 'button primary', disabled: controller !== null || !files.length || !receipts.length,
        onclick: () => void start(), onkeydown: ignoreRepeat }, t('batch.run')),
      controller ? el('button', { id: 'batch-cancel', type: 'button', class: 'button', onclick: () => cancel() }, t('common.cancel')) : null,
    );
  }

  /** `previous` makes this a retry: only its unreachable items go to the network again, without re-hashing. */
  async function start(previous?: Run): Promise<void> {
    if (controller) return;
    const selectedFiles = [...files];
    const selectedReceipts = [...receipts];
    const { pairs, problems } = planEvidencePairs(selectedFiles.map((f) => f.name), selectedReceipts.map((f) => f.name), receiptName, upgradedName);
    if (problems.length > 0) {
      show({ kind: 'pair-error', problems });
      return;
    }
    const abort = new AbortController();
    const operation = ++generation;
    const current = (): boolean => operation === generation && !abort.signal.aborted;
    const stopIfCancelled = (): void => {
      if (abort.signal.aborted) throw new UnalteredError('ABORTED', 'Cancelled');
    };
    const run: Run = { kind: 'run', phase: 'running', total: pairs.length, results: [], current: { index: 0, name: pairs[0]!.fileName, progress: 0 },
      digests: new Map(previous?.digests), report: null };
    controller = abort;
    cancel = () => {
      stop(previous ?? (run.results.length > 0 ? finish(run, 'cancelled') : { kind: 'cancelled' }));
      renderActions();
      settleFocus(actions.querySelector('#batch-run'), {}, output);
    };
    // The retry or run button is about to go or be disabled; hold keyboard users at the results. The retry button goes
    // for good, so its user is held even where a click does not focus it.
    const held = focusOn(actions, output) ?? (previous ? { preventScroll: true } : null);
    show(run);
    if (held) waitAt(output, held);
    renderActions();
    // One set of explorer sources per run: receipts that share a block ask each explorer for it once.
    const cfg = verifyConfigFromSettings(abort.signal);
    try {
      await verifyBatch(pairs, async (pair) => {
        stopIfCancelled();
        const earlier = previous?.results.find((r) => r.input.fileName === pair.fileName);
        if (earlier && earlier.status !== 'UNREACHABLE') {
          if (earlier.status === 'ERROR') throw new Error(earlier.error);
          return earlier.report;
        }
        const file = selectedFiles.find((f) => f.name === pair.fileName)!;
        const receipt = selectedReceipts.find((f) => f.name === pair.receiptName)!;
        run.current = { index: run.results.length, name: pair.fileName, progress: 0 };
        renderStep(run);
        try {
          let hashed = run.digests.get(pair.fileName);
          if (!hashed) {
            hashed = await hashBlob(file, {
              signal: abort.signal,
              onProgress: (done) => {
                if (!current()) return;
                run.current.progress = file.size === 0 ? 1 : Math.min(1, done / file.size);
                const bar = step?.querySelector('progress');
                if (bar) bar.value = run.current.progress;
              },
            });
            stopIfCancelled();
            run.digests.set(pair.fileName, hashed);
          }
          // One byte past the limit is enough for the core to refuse it, with the verdict the CLI records.
          const proof = new Uint8Array(await awaitAbortable((receipt.size > LIMITS.maxInputBytes ? receipt.slice(0, LIMITS.maxInputBytes + 1) : receipt).arrayBuffer(), abort.signal));
          stopIfCancelled();
          run.current.progress = null;
          renderStep(run);
          return await verify(hashed.digest, proof, cfg);
        } catch (error) {
          // Only fixed text reaches the screen and the report (SR-8).
          throw new Error(safeMessage(error), { cause: error });
        }
      }, abort.signal, (result) => {
        if (!current()) return;
        run.results.push(result);
        frame?.list.appendChild(resultItem(result));
        renderTrust(run);
      });
      if (!current()) return;
      const done = finish(run, 'done');
      show(done);
      announce(t('batch.summary', summarizeBatch(done.results)), owner);
    } catch (error) {
      if (current()) show({ kind: 'error', message: safeMessage(error) });
    } finally {
      if (operation === generation) {
        controller = null;
        const waiting = focusOn(actions) ?? held;
        renderActions();
        settleFocus(output.querySelector('.batch-summary') ?? actions.querySelector('#batch-run'), waiting, output);
      }
    }
  }

  function select(selected: File[], into: 'files' | 'receipts'): void {
    stop(null);
    const split = splitSelection(selected, into);
    const other = into === 'files' ? receipts : files;
    // A stray file among the receipts must not throw away what was chosen in the other input.
    if (split && (other.length === 0 || split.complete)) ({ files, receipts } = split);
    else if (into === 'files') files = selected;
    else receipts = selected;
    renderActions();
  }

  function relabel(): void {
    setChildren(root,
      el('h3', {}, t('batch.title')),
      el('p', { class: 'muted' }, t('batch.instructions')),
      dropZone({ id: 'batch-files', label: t('batch.files'), hint: t('batch.fileHint'), help: t('help.batchFiles'), multiple: true,
        onFiles: (selected) => select(selected, 'files') }),
      dropZone({ id: 'batch-receipts', label: t('batch.receipts'), hint: t('batch.receiptHint'), help: t('help.batchReceipts'), multiple: true, accept: '.ots',
        onFiles: (selected) => select(selected, 'receipts') }),
      actions,
      output,
    );
    renderActions();
    frame = null;
    show(shown);
  }

  relabel();
  return { root, relabel };
}
