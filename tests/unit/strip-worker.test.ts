// The cleaning worker (ADR-016): what the page accepts from it, how it is stopped, and when the page decides itself.
import { getEventListeners } from 'node:events';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { concat } from '../../src/core/bytes';
import { stripMetadata } from '../../src/core/strip';
import { cleanBytes, type CleanFormat } from '../../src/core/strip/clean';
import { cleanInWorker, readCleanResult, WORKER_STARTUP_MS } from '../../src/core/strip/worker-client';
import { makeMp3, makeWav } from '../helpers/audio';
import { chunk, makeJpeg, makePng } from '../helpers/images';

class FakeWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  sent: unknown[] = [];
  disposed = 0;
  constructor(private readonly answer?: (request: { blob: Blob; format: CleanFormat }, reply: (data: unknown) => void) => void) {}
  postMessage(request: { blob: Blob; format: CleanFormat }): void {
    this.sent.push(request);
    this.answer?.(request, (data) => this.onmessage?.({ data }));
  }
  readonly factory = (): { worker: Worker; dispose(): void } => ({ worker: this as unknown as Worker, dispose: () => { this.disposed++; } });
}

const blobOf = (bytes: Uint8Array): Blob => new Blob([bytes as BlobPart]);
const dirty = makeJpeg({ exif: { orientation: 6, gps: true }, icc: true });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('answers the page accepts', () => {
  const good = cleanBytes('jpeg', dirty);
  if (good.kind !== 'cleaned') throw new Error('fixture must clean');
  const read = (value: unknown, format: CleanFormat = 'jpeg'): unknown => readCleanResult(value, format, dirty.length);

  it('passes through every real outcome of every format unchanged', () => {
    for (const [format, input] of [['jpeg', dirty], ['png', makePng({ icc: true, text: true })], ['wav', makeWav({ extra: true })], ['mp3', makeMp3({ id3v2: true })],
      ['jpeg', makeJpeg({ noEoi: true })], ['jpeg', makeJpeg({ arithmetic: true })], ['png', makePng({ apng: true })]] as const) {
      const result = cleanBytes(format, input);
      expect(readCleanResult(structuredClone(result), format, input.length)).toEqual(result);
    }
  });

  it('property: accepts whatever the cleaners produce, also for damaged and hostile files', () => {
    const files = [['jpeg', dirty], ['png', makePng({ icc: true, text: true, exif: true, private: true })], ['wav', makeWav({ extra: true, oddPad: 5 })], ['mp3', makeMp3({ id3v2: true, ape: true })]] as const;
    let accepted = 0;
    fc.assert(fc.property(fc.constantFrom(...files), fc.nat(), fc.uint8Array({ minLength: 1, maxLength: 4 }), fc.nat(3), ([format, file], at, patch, cut) => {
      const input = file.slice(0, file.length - cut);
      input.set(patch.subarray(0, input.length - (at % input.length)), at % input.length);
      const result = cleanBytes(format, input);
      expect(readCleanResult(result, format, input.length)).toEqual(result);
      if (result.kind === 'cleaned') accepted++;
    }), { seed: 20261224, numRuns: 4000 });
    expect(accepted).toBeGreaterThan(200);
  });

  it('never reads a refusal as cleaned: mixed, relabelled or incomplete messages are no answer', () => {
    const refusal = { kind: 'rejected', reason: 'The JPEG is truncated (no end marker).' };
    expect(read(refusal)).toEqual(refusal);
    for (const [label, value] of [
      ['refusal with a file attached', { ...refusal, output: good.output }],
      ['refusal relabelled as cleaned', { ...refusal, kind: 'cleaned' }],
      ['cleaned with a refusal reason', { ...good, reason: refusal.reason }],
      ['refusal without a reason', { kind: 'rejected' }],
      ['unsupported with an empty reason', { kind: 'unsupported', reason: '' }],
      ['over-long reason', { kind: 'rejected', reason: 'x'.repeat(5000) }],
      ['unknown kind', { ...good, kind: 'ok' }],
      ['no output', { ...good, output: undefined }],
      ['empty output', { ...good, output: new Uint8Array() }],
      ['output that is not bytes', { ...good, output: [...good.output] }],
      ['output of another format', { ...good, output: makePng() }],
      ['output larger than the input', { ...good, output: Uint8Array.from([...good.output, ...new Uint8Array(dirty.length)]) }],
      ['no report', { ...good, removed: undefined }],
      ['report with a non-text entry', { ...good, removed: ['Comment', 1] }],
      ['unbounded report', { ...good, removed: new Array(1000).fill('Comment') }],
      ['impossible orientation', { ...good, orientation: 9 }],
      ['orientation as text', { ...good, orientation: '6' }],
      ['colour flag that is not true', { ...good, colorProfileRemoved: 'yes' }],
      ['nothing', undefined], ['null', null], ['text', 'cleaned'],
    ] as const) expect(read(value), label).toBeNull();
    expect(read(good, 'png')).toBeNull();
  });
});

describe('worker lifecycle', () => {
  it('returns the worker result and releases the worker and the abort listener', async () => {
    const controller = new AbortController();
    const worker = new FakeWorker((request, reply) => {
      void request.blob.arrayBuffer().then((b) => { reply({ type: 'ready' }); reply({ type: 'done', result: cleanBytes(request.format, new Uint8Array(b)) }); });
    });
    expect(await cleanInWorker(blobOf(dirty), 'jpeg', controller.signal, worker.factory)).toEqual(cleanBytes('jpeg', dirty));
    expect(worker.disposed).toBe(1);
    expect(worker.onmessage).toBeNull();
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  it('abort stops a busy worker at once, and its late answer is ignored', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const worker = new FakeWorker((_request, reply) => reply({ type: 'ready' }));
    const pending = cleanInWorker(blobOf(dirty), 'jpeg', controller.signal, worker.factory);
    const late = worker.onmessage!;
    controller.abort();
    expect(worker.disposed).toBe(1);
    await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });
    late({ data: { type: 'done', result: cleanBytes('jpeg', dirty) } });
    await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });
    expect(vi.getTimerCount()).toBe(0);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });

  it('does not start a worker for a cancelled request', async () => {
    const worker = new FakeWorker();
    await expect(cleanInWorker(blobOf(dirty), 'jpeg', AbortSignal.abort(), worker.factory)).rejects.toMatchObject({ code: 'ABORTED' });
    expect(worker.sent).toEqual([]);
  });

  it('gives up on a worker that never starts, but not on one that is still reading', async () => {
    vi.useFakeTimers();
    const silent = new FakeWorker();
    const none = cleanInWorker(blobOf(dirty), 'jpeg', undefined, silent.factory);
    await vi.advanceTimersByTimeAsync(WORKER_STARTUP_MS);
    expect(await none).toBeNull();
    expect(silent.disposed).toBe(1);

    const slow = new FakeWorker((_request, reply) => reply({ type: 'ready' }));
    let settled = false;
    void cleanInWorker(blobOf(dirty), 'jpeg', undefined, slow.factory).then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(100 * WORKER_STARTUP_MS);
    expect(settled).toBe(false);
    slow.onmessage!({ data: { type: 'error' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
  });

  it('reports no answer when there is no worker, it fails, or it cannot be given the file', async () => {
    expect(await cleanInWorker(blobOf(dirty), 'jpeg', undefined, () => null)).toBeNull();
    for (const event of ['onerror', 'onmessageerror'] as const) {
      const worker = new FakeWorker();
      const pending = cleanInWorker(blobOf(dirty), 'jpeg', undefined, worker.factory);
      worker[event]!();
      expect(await pending, event).toBeNull();
      expect(worker.disposed).toBe(1);
    }
    const refusing = new FakeWorker(() => { throw new DOMException('no clone', 'DataCloneError'); });
    expect(await cleanInWorker(blobOf(dirty), 'jpeg', undefined, refusing.factory)).toBeNull();
  });
});

describe('stripMetadata with a worker', () => {
  /** Uses the page's real worker factory (hasher.ts) with a stand-in for the browser's Worker class. */
  function installWorker(worker: FakeWorker): { terminated(): number } {
    let terminated = 0;
    vi.stubGlobal('Worker', class { constructor() { return Object.assign(worker, { terminate: () => { terminated++; } }); } });
    vi.stubGlobal('__QR_WORKER_INLINE__', 'void 0');
    return { terminated: () => terminated };
  }

  it('uses the worker answer without reading the file on the page thread', async () => {
    const blob = blobOf(dirty);
    const read = vi.spyOn(blob, 'arrayBuffer');
    const state = installWorker(new FakeWorker((request, reply) => reply({ type: 'done', result: cleanBytes(request.format, dirty) })));
    const r = await stripMetadata(blob);
    expect(r).toMatchObject({ kind: 'cleaned', format: 'jpeg', orientation: 6, colorProfileRemoved: true });
    expect(r.kind === 'cleaned' && r.output.type).toBe('image/jpeg');
    expect(read).not.toHaveBeenCalled();
    expect(state.terminated()).toBe(1);
  });

  it('decides on the page thread when the worker fails or sends anything unexpected', async () => {
    const direct = await stripMetadata(blobOf(dirty));
    const broken = makeJpeg({ noEoi: true });
    for (const answer of [{ type: 'error' }, { type: 'done' }, 'cleaned', { type: 'done', result: { kind: 'cleaned', output: dirty, removed: [], reason: 'x' } }]) {
      installWorker(new FakeWorker((_request, reply) => reply(answer)));
      expect(await stripMetadata(blobOf(dirty))).toEqual(direct);
      expect(await stripMetadata(blobOf(broken))).toEqual({ kind: 'rejected', reason: 'The JPEG ends unexpectedly.' });
    }
  });

  it('cancelling terminates the real worker object', async () => {
    const controller = new AbortController();
    const worker = new FakeWorker((_request, reply) => reply({ type: 'ready' }));
    const state = installWorker(worker);
    const pending = stripMetadata(blobOf(dirty), controller.signal);
    await vi.waitFor(() => expect(worker.sent).toHaveLength(1));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'ABORTED' });
    expect(state.terminated()).toBe(1);
  });
});

describe('handing a large cleaned file to the page', () => {
  // WebKit copies the bytes given to a Blob on the page's thread, so the size of one copy is the length of one pause.
  const PIECE = 8 * 1024 * 1024;
  // The cleaner checks lengths and checksums only, so the picture data can be a pattern that shows any misplaced piece.
  const large = concat(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), chunk('IHDR', Uint8Array.of(0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0)),
    chunk('IDAT', Uint8Array.from({ length: 2 * PIECE + 6 }, (_, i) => i * 31 + (i >>> 16))), chunk('IEND'));

  it('copies it in pieces, with a task between them, and keeps every byte', async () => {
    const events: string[] = [];
    const NativeBlob = Blob;
    vi.stubGlobal('Blob', class extends NativeBlob {
      constructor(parts: BlobPart[], options?: BlobPropertyBag) {
        super(parts, options);
        const bytes = parts.reduce((sum, part) => sum + (part instanceof NativeBlob ? 0 : (part as Uint8Array).byteLength), 0);
        events.push(bytes ? `copy ${bytes <= PIECE ? 'piece' : bytes}` : 'join');
      }
    });
    const input = new NativeBlob([large as BlobPart]);
    // Another task that is always waiting, as a click or a paint would be. It must get its turn before each next piece.
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { if (events.at(-1) !== 'task') events.push('task'); port2.postMessage(null); };
    port2.postMessage(null);
    const out = await stripMetadata(input).finally(() => port1.close());
    expect(events.slice(events.indexOf('copy piece'))).toEqual(['copy piece', 'task', 'copy piece', 'task', 'copy piece', 'join']);
    const expected = cleanBytes('png', large);
    if (out.kind !== 'cleaned' || expected.kind !== 'cleaned') throw new Error('not cleaned');
    expect(out.output.type).toBe('image/png');
    expect(Buffer.from(await out.output.arrayBuffer()).equals(Buffer.from(expected.output))).toBe(true);
  });

  it('stops between two pieces when cancelled', async () => {
    const NativeBlob = Blob;
    const cancel = new AbortController();
    let copies = 0;
    vi.stubGlobal('Blob', class extends NativeBlob {
      constructor(parts: BlobPart[], options?: BlobPropertyBag) {
        super(parts, options);
        copies++;
        cancel.abort();
      }
    });
    await expect(stripMetadata(new NativeBlob([large as BlobPart]), cancel.signal)).rejects.toMatchObject({ code: 'ABORTED' });
    expect(copies).toBe(1);
  });
});

describe('unreadable files', () => {
  it('reports a typed, generic error instead of the browser message, for the header and for the whole file', async () => {
    const failure = new DOMException('/srv/private/photo.jpg could not be read', 'NotReadableError');
    const whole = blobOf(dirty);
    vi.spyOn(whole, 'arrayBuffer').mockRejectedValue(failure);
    const header = blobOf(dirty);
    vi.spyOn(header, 'slice').mockReturnValue({ arrayBuffer: () => Promise.reject(failure) } as unknown as Blob);
    for (const blob of [whole, header]) {
      await expect(stripMetadata(blob)).rejects.toMatchObject({ code: 'INPUT_UNREADABLE', message: 'The browser stopped delivering the file. Try again, or copy the file to a local disk first.' });
    }
  });
});

describe('the shared worker script', () => {
  it('answers cleaning requests and leaves every other message to the QR scanner', async () => {
    const sent: { message: unknown; transfer: Transferable[] }[] = [];
    vi.stubGlobal('postMessage', (message: unknown, transfer: Transferable[] = []) => { sent.push({ message, transfer }); });
    vi.stubGlobal('onmessage', null);
    await import('../../src/core/strip/media.worker');
    const send = (data: unknown): void => (globalThis as unknown as { onmessage(event: unknown): void }).onmessage({ data });

    send({ type: 'clean', format: 'jpeg', blob: blobOf(dirty) });
    expect(sent[0]!.message).toEqual({ type: 'ready' }); // before the file is read
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    const expected = cleanBytes('jpeg', dirty);
    expect(sent[1]!.message).toEqual({ type: 'done', result: expected });
    const { result } = sent[1]!.message as { result: { output: Uint8Array } };
    expect(sent[1]!.transfer).toEqual([result.output.buffer]);
    expect(result.output.byteLength).toBe(result.output.buffer.byteLength); // nothing but the cleaned copy is handed over

    send({ type: 'clean', format: 'jpeg', blob: blobOf(makeJpeg({ noEoi: true })) });
    await vi.waitFor(() => expect(sent).toHaveLength(4));
    expect(sent[3]).toEqual({ message: { type: 'done', result: { kind: 'rejected', reason: 'The JPEG ends unexpectedly.' } }, transfer: [] });

    send({ type: 'clean', format: 'jpeg', blob: { arrayBuffer: () => Promise.reject(new Error('unreadable here')) } });
    await vi.waitFor(() => expect(sent).toHaveLength(6));
    expect(sent[5]!.message).toEqual({ type: 'error' });

    send({ data: new Uint8ClampedArray(40 * 40 * 4).fill(255), width: 40, height: 40 });
    expect(sent[6]!.message).toEqual({ ok: true, frames: [] });
    send(null);
    expect(sent[7]!.message).toEqual({ ok: false });
  });
});
