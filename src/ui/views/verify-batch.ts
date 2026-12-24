// Batch verification (up to 50 files). Inputs are separate from single-file Verify; never match by upload order.
import { awaitAbortable } from '../../core/hash/stream';
import { hashBlob } from '../../core/hash/hasher';
import { safeMessage, UnalteredError } from '../../core/errors';
import { verify } from '../../core/ots/verify';
import { planEvidencePairs, type PairProblem } from '../../core/reports/batch-pair';
import { createBatchReportJson, summarizeBatch, type BatchItem } from '../../core/reports/batch-report';
import { verifyBatch, type BatchResult } from '../../core/reports/batch-verify';
import { coreText } from '../core-text';
import { announce, dropZone, el, setChildren } from '../dom';
import { downloadLink, receiptName, revokeOwner, upgradedName } from '../download';
import { verifyConfigFromSettings } from '../state';
import { t } from '../strings';
import { localNodeInstructions } from './about';
import { BODY, checkReceiptSize, failedSources, ICON, TITLE } from './verify-result';

interface Run {
  kind: 'run';
  phase: 'running' | 'done' | 'cancelled';
  total: number;
  results: BatchResult<BatchItem>[];
  /** progress is null once hashing ends and the Bitcoin sources are being checked. */
  current: { index: number; name: string; progress: number | null };
  report: Blob | null;
}
type Shown = Run | { kind: 'cancelled' } | { kind: 'pair-error'; problems: PairProblem[] } | { kind: 'error'; message: string } | null;

export interface BatchView {
  root: HTMLElement;
  relabel(): void;
}

const isReceiptName = (name: string): boolean => /\.ots$/i.test(name);

/**
 * A mixed selection holds originals and receipts together. A .ots file whose own receipt is also selected is an
 * original (stamping a receipt is allowed). A selection of only one sort is left to the input it was given to.
 */
function splitSelection(selected: File[]): { files: File[]; receipts: File[] } | null {
  const names = new Set(selected.map((f) => f.name));
  const isReceipt = (f: File): boolean => isReceiptName(f.name) && !names.has(`${f.name}.ots`);
  const receipts = selected.filter(isReceipt);
  const files = selected.filter((f) => !isReceipt(f));
  return receipts.length > 0 && files.length > 0 ? { files, receipts } : null;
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
    state ? el('p', {}, t(BODY[state])) : null,
    detail ? el('p', { class: 'muted' }, coreText(detail)) : null,
    bitcoin ? el('p', {}, t('batch.block', { height: bitcoin.height })) : null,
    bitcoin ? el('p', {}, t('verify.d.noLater', { time: bitcoin.blockTimeUtc })) : null,
    bitcoin ? el('p', { class: 'muted' }, `${t('verify.d.sources')}: ${bitcoin.sourcesAgreeing.join(', ')}`) : null,
    calendars?.length ? el('p', { class: 'muted' }, `${t('verify.d.calendars')}: ${calendars.join(', ')}`) : null,
    report ? failedSources(report) : null,
  );
}

export function mountBatch(owner: HTMLElement): BatchView {
  const root = el('section', { class: 'batch-verify' });
  const output = el('div', { class: 'batch-results', 'aria-live': 'polite' });
  const actions = el('div', { class: 'actions' });
  let files: File[] = [];
  let receipts: File[] = [];
  let controller: AbortController | null = null;
  let generation = 0;
  let shown: Shown = null;
  // Kept while a batch runs so progress and new results extend the live region instead of replacing it.
  let step: HTMLElement | null = null;
  let list: HTMLElement | null = null;

  function renderStep(run: Run): void {
    if (!step) return;
    const { index, name, progress } = run.current;
    const label = t('batch.current', { n: index + 1, total: run.total, name });
    setChildren(step, progress === null
      ? el('p', {}, `${label} – ${t('verify.sources')}`)
      : el('label', { class: 'progress-label' }, `${label} – ${t('verify.hashing')}`, el('progress', { max: 1, value: progress })));
  }

  function renderRun(run: Run): Node[] {
    const running = run.phase === 'running';
    list = el('ul', {}, ...run.results.map(resultItem));
    step = running ? el('div', {}) : null;
    if (step) renderStep(run);
    if (step) return [el('p', { role: 'status' }, t('batch.working')), step, list];
    const summary = summarizeBatch(run.results);
    const nodes: Node[] = [];
    if (run.phase === 'cancelled') {
      nodes.push(el('p', { role: 'status' }, t('batch.cancelled')),
        el('p', { class: 'notice warn' }, t('batch.incomplete', { done: run.results.length, total: run.total })));
    }
    nodes.push(el('p', { class: 'batch-summary' }, el('strong', {}, t('batch.summary', summary))));
    if (summary.pending > 0) nodes.push(el('p', { class: 'notice pending' }, t('copy.pendingNotProof')));
    // FR-8: a confirmed result is never shown without its trust level.
    if (summary.verified > 0) {
      nodes.push(el('div', { class: 'notice trust' },
        el('p', {}, el('strong', {}, t('verify.trust.title')), ' ', t('verify.trust.l1')),
        el('p', {}, t('verify.trust.l2')),
        el('p', { class: 'muted' }, t('verify.trust.timeCaveat')),
        localNodeInstructions()));
    }
    nodes.push(list);
    if (run.report) {
      nodes.push(downloadLink(t('batch.download'),
        run.phase === 'done' ? 'unaltered-batch-report.json' : 'unaltered-batch-report-incomplete.json',
        run.report, 'application/json', undefined, { owner: root, key: 'batch-report' }));
    }
    return nodes;
  }

  function show(next: Shown): void {
    if (next !== shown) revokeOwner(root);
    shown = next;
    step = list = null;
    if (next === null) setChildren(output);
    else if (next.kind === 'cancelled') setChildren(output, el('p', { role: 'status' }, t('batch.cancelled')));
    else if (next.kind === 'pair-error') {
      const lines = next.problems.map(problemText).filter((line): line is string => line !== null);
      setChildren(output, el('div', { role: 'alert', class: 'error' },
        el('p', {}, t('batch.pairError')),
        lines.length ? el('ul', {}, ...lines.map((line) => el('li', {}, line))) : null));
    } else if (next.kind === 'error') setChildren(output, el('p', { class: 'error', role: 'alert' }, coreText(next.message)));
    else setChildren(output, ...renderRun(next));
  }

  function stop(next: Shown): void {
    generation++;
    controller?.abort();
    controller = null;
    show(next);
  }

  /** Ends a run with what completed; the digests stay with the run so the report never re-reads a file. */
  function finish(run: Run, phase: 'done' | 'cancelled', digests: Map<string, string>): Run {
    let report: Blob | null = null;
    if (run.results.length > 0) {
      report = new Blob([createBatchReportJson(run.results, (name) => digests.get(name), run.total)], { type: 'application/json' });
    }
    return { ...run, phase, report };
  }

  let cancel: () => void = () => {};

  function renderActions(): void {
    setChildren(actions,
      el('p', {}, t('batch.selected', { files: files.length, receipts: receipts.length })),
      el('button', { type: 'button', class: 'button primary', disabled: controller !== null || !files.length || !receipts.length,
        onclick: () => void start() }, t('batch.run')),
      controller ? el('button', { type: 'button', class: 'button', onclick: () => cancel() }, t('common.cancel')) : null,
    );
  }

  async function start(): Promise<void> {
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
    const digests = new Map<string, string>();
    const run: Run = { kind: 'run', phase: 'running', total: pairs.length, results: [], current: { index: 0, name: pairs[0]!.fileName, progress: 0 }, report: null };
    controller = abort;
    cancel = () => {
      stop(run.results.length > 0 ? finish(run, 'cancelled', digests) : { kind: 'cancelled' });
      renderActions();
    };
    renderActions();
    show(run);
    try {
      await verifyBatch(pairs, async (pair) => {
        stopIfCancelled();
        const file = selectedFiles.find((f) => f.name === pair.fileName)!;
        const receipt = selectedReceipts.find((f) => f.name === pair.receiptName)!;
        run.current = { index: run.results.length, name: pair.fileName, progress: 0 };
        renderStep(run);
        try {
          checkReceiptSize(receipt);
          const hashed = await hashBlob(file, {
            signal: abort.signal,
            onProgress: (done) => {
              if (!current()) return;
              run.current.progress = file.size === 0 ? 1 : Math.min(1, done / file.size);
              const bar = step?.querySelector('progress');
              if (bar) bar.value = run.current.progress;
            },
          });
          stopIfCancelled();
          digests.set(pair.fileName, hashed.hex);
          const proof = new Uint8Array(await awaitAbortable(receipt.arrayBuffer(), abort.signal));
          stopIfCancelled();
          run.current.progress = null;
          renderStep(run);
          return await verify(hashed.digest, proof, verifyConfigFromSettings(abort.signal));
        } catch (error) {
          // Only fixed text reaches the screen and the report (SR-8).
          throw new Error(safeMessage(error), { cause: error });
        }
      }, abort.signal, (result) => {
        if (!current()) return;
        run.results.push(result);
        list?.appendChild(resultItem(result));
      });
      if (!current()) return;
      const done = finish(run, 'done', digests);
      show(done);
      announce(t('batch.summary', summarizeBatch(done.results)), owner);
    } catch (error) {
      if (current()) show({ kind: 'error', message: safeMessage(error) });
    } finally {
      if (operation === generation) {
        controller = null;
        renderActions();
      }
    }
  }

  function select(selected: File[], into: 'files' | 'receipts'): void {
    stop(null);
    const split = splitSelection(selected);
    if (split) ({ files, receipts } = split);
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
    show(shown);
  }

  relabel();
  return { root, relabel };
}
