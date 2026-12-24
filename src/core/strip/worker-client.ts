// Runs the cleaning decision in a worker so a large file neither freezes the page nor outlives Cancel (ADR-016).
import { UnalteredError } from '../errors';
import { makeQrWorker } from '../hash/hasher';
import type { CleanFormat, CleanResult } from './clean';
import { detectKind } from './detect';
import type { CleanRequest } from './media.worker';

/** Worker initialization only; reading and cleaning have no overall deadline. */
export const WORKER_STARTUP_MS = 10_000;
/** Above anything the cleaners produce: their summaries stop at 65 entries. */
const MAX_LABELS = 128;
const MAX_TEXT = 300;

type WorkerFactory = () => { worker: Worker; dispose(): void } | null;
/** hasher.ts owns the page's only Trusted Types policy, so its factory starts this worker too. */
const startWorker: WorkerFactory = () => (typeof Worker === 'undefined' ? null : makeQrWorker());

const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_TEXT;

/**
 * The worker's answer, or null when it is not exactly one of the three outcomes for this request. Null means "no answer":
 * the page then decides from the file itself, so a garbled or mixed message can never turn a refusal into a cleaned copy.
 */
export function readCleanResult(value: unknown, format: CleanFormat, inputSize: number): CleanResult | null {
  if (typeof value !== 'object' || value === null) return null;
  const { kind, reason, output, removed, orientation, colorProfileRemoved } = value as Record<string, unknown>;
  if (kind === 'unsupported' || kind === 'rejected') return isText(reason) && output === undefined ? { kind, reason } : null;
  if (kind !== 'cleaned' || reason !== undefined) return null;
  // Cleaning only drops bytes, except for the pad byte a WAV writer left out.
  if (!(output instanceof Uint8Array) || output.length > inputSize + 1 || detectKind(output.subarray(0, 16)) !== format) return null;
  if (!Array.isArray(removed) || removed.length > MAX_LABELS || !removed.every(isText)) return null;
  if (orientation !== undefined && !(Number.isInteger(orientation) && (orientation as number) >= 1 && (orientation as number) <= 8)) return null;
  if (colorProfileRemoved !== undefined && colorProfileRemoved !== true) return null;
  return {
    kind, output, removed,
    ...(orientation === undefined ? {} : { orientation: orientation as number }),
    ...(colorProfileRemoved ? { colorProfileRemoved } : {}),
  };
}

/** Resolves null when no worker can answer. Abort terminates the worker, whatever it is doing. */
export function cleanInWorker(blob: Blob, format: CleanFormat, signal?: AbortSignal, factory = startWorker): Promise<CleanResult | null> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new UnalteredError('ABORTED', 'Cancelled.'));
    const owned = factory();
    if (!owned) return resolve(null);
    const { worker } = owned;
    const stop = (): void => {
      clearTimeout(startup);
      signal?.removeEventListener('abort', abort);
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      owned.dispose();
    };
    const finish = (result: CleanResult | null): void => { stop(); resolve(result); };
    const abort = (): void => { stop(); reject(new UnalteredError('ABORTED', 'Cancelled.')); };
    const startup = setTimeout(() => finish(null), WORKER_STARTUP_MS);
    signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = (event: MessageEvent<unknown>) => {
      const message = event.data as { type?: unknown; result?: unknown } | null;
      if (message?.type === 'ready') clearTimeout(startup);
      else finish(message?.type === 'done' ? readCleanResult(message.result, format, blob.size) : null);
    };
    worker.onerror = worker.onmessageerror = () => finish(null);
    try {
      worker.postMessage({ type: 'clean', format, blob } satisfies CleanRequest);
    } catch {
      finish(null);
    }
  });
}
