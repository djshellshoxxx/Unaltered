// The page's second inline worker: it cleans files (clean.ts) and decodes QR images (archive/qr-scan.worker.ts). Both are
// occasional jobs in a worker that lives for one request, so they share one inlined source and one approved way to start it.
import '../archive/qr-scan.worker'; // installs the QR handler, which keeps every message that is not a cleaning request
import { cleanBytes, type CleanFormat } from './clean';

export interface CleanRequest {
  type: 'clean';
  format: CleanFormat;
  blob: Blob;
}

// The DOM and WebWorker libs conflict, so describe the few worker globals we use.
const ctx = globalThis as unknown as {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};
const scanQr = ctx.onmessage;

ctx.onmessage = (event) => {
  const request = event.data as CleanRequest | null;
  if (request?.type !== 'clean') return scanQr?.(event);
  // Acknowledge before reading, which can be slow without the worker having failed.
  ctx.postMessage({ type: 'ready' });
  void request.blob.arrayBuffer().then((buffer) => {
    const result = cleanBytes(request.format, new Uint8Array(buffer));
    ctx.postMessage({ type: 'done', result }, result.kind === 'cleaned' ? [result.output.buffer] : []);
    // Not an answer about the file: WebKit's single-file build, for one, cannot read the Blob here. The page decides then.
  }).catch(() => ctx.postMessage({ type: 'error' }));
};
