// stripMetadata (SPEC 5.2): allowlist rewriters for JPEG, PNG, WAV and MP3. Digest must be computed over `output`.
import { UnalteredError } from '../errors';
import { cleanInWorker } from './worker-client'; // before ./clean: bundle order decides the download size (scripts/build.mjs)
import { cleanBytes, type CleanFormat } from './clean';
import { detectBlob, readBlob } from './detect';

export type { CleanFormat } from './clean';

export const MIME: Record<CleanFormat, string> = { jpeg: 'image/jpeg', png: 'image/png', wav: 'audio/wav', mp3: 'audio/mpeg' };

export type StripOutcome =
  | {
      kind: 'cleaned';
      format: CleanFormat;
      output: Blob;
      removed: string[];
      orientation?: number;
      /** An ICC profile, or PNG colour space chunks other than sRGB's, were dropped, so colours can shift. */
      colorProfileRemoved?: boolean;
    }
  | { kind: 'unsupported'; reason: string } // caller MUST warn the user
  | { kind: 'rejected'; reason: string }; // malformed: caller MUST refuse

export const MAX_STRIP_BYTES = 256 * 1024 * 1024;

/** The most bytes copied into a Blob without a break. */
const PIECE_BYTES = 8 * 1024 * 1024;

/** Lets the page handle input and paint. A timer would do too, but browsers slow timers down in a hidden tab. */
const pause = (): Promise<void> => new Promise((resolve) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); resolve(); };
  port2.postMessage(null);
});

/** WebKit copies the bytes on the page's thread, which froze the page for a quarter of a second with a 96 MiB file. */
async function toBlob(bytes: Uint8Array, type: string, signal?: AbortSignal): Promise<Blob> {
  const pieces: Blob[] = [];
  for (let at = 0; at < bytes.length; at += PIECE_BYTES) {
    if (at > 0) await pause();
    if (signal?.aborted) throw new UnalteredError('ABORTED', 'Cancelled.');
    pieces.push(new Blob([bytes.subarray(at, at + PIECE_BYTES) as BlobPart]));
  }
  return new Blob(pieces, { type });
}

export async function stripMetadata(blob: Blob, signal?: AbortSignal): Promise<StripOutcome> {
  const kind = await detectBlob(blob, signal);
  if (signal?.aborted) throw new UnalteredError('ABORTED', 'Cancelled.');
  if (kind !== 'jpeg' && kind !== 'png' && kind !== 'wav' && kind !== 'mp3') {
    return { kind: 'unsupported', reason: 'This file type may contain hidden data we cannot remove.' };
  }
  // Not a sign of damage: the original can still be stamped once its hidden data is acknowledged.
  if (blob.size > MAX_STRIP_BYTES) return { kind: 'unsupported', reason: 'This file is too large to clean safely in the browser.' };
  let result = await cleanInWorker(blob, kind, signal);
  if (!result) {
    // No worker, or one that could not read the file: the same decision on this thread (Node and the CLI always end here).
    const bytes = await readBlob(blob, signal);
    if (signal?.aborted) throw new UnalteredError('ABORTED', 'Cancelled.');
    result = cleanBytes(kind, bytes);
  }
  if (result.kind !== 'cleaned') return result;
  const { output, ...report } = result;
  return { ...report, format: kind, output: await toBlob(output, MIME[kind], signal) };
}

export { detectBlob, detectKind } from './detect';
export type { FileKind } from './detect';
export { EXIF_KINDS } from './exif';
export { cleanMp3, cleanWav, selfCheckAudio } from './audio';
export { cleanJpeg, selfCheckJpeg } from './jpeg';
export { cleanPng, selfCheckPng, crc32 } from './png';
