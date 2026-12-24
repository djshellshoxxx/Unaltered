// stripMetadata (SPEC 5.2): allowlist rewriters for JPEG, PNG, WAV and MP3. Digest must be computed over `output`.
import { UnalteredError } from '../errors';
import { awaitAbortable } from '../hash/stream';
import { cleanBytes, type CleanFormat } from './clean';
import { detectBlob } from './detect';

export type { CleanFormat } from './clean';

export const MIME: Record<CleanFormat, string> = { jpeg: 'image/jpeg', png: 'image/png', wav: 'audio/wav', mp3: 'audio/mpeg' };

export type StripOutcome =
  | {
      kind: 'cleaned';
      format: CleanFormat;
      output: Blob;
      removed: string[];
      orientation?: number;
      /** An embedded ICC profile was dropped, so colours can shift for pictures that are not sRGB. */
      colorProfileRemoved?: boolean;
    }
  | { kind: 'unsupported'; reason: string } // caller MUST warn the user
  | { kind: 'rejected'; reason: string }; // malformed: caller MUST refuse

export const MAX_STRIP_BYTES = 256 * 1024 * 1024;

export async function stripMetadata(blob: Blob, signal?: AbortSignal): Promise<StripOutcome> {
  const kind = await detectBlob(blob, signal);
  if (signal?.aborted) throw new UnalteredError('ABORTED', 'Cancelled.');
  if (kind !== 'jpeg' && kind !== 'png' && kind !== 'wav' && kind !== 'mp3') {
    return { kind: 'unsupported', reason: 'This file type may contain hidden data we cannot remove.' };
  }
  if (blob.size > MAX_STRIP_BYTES) return { kind: 'rejected', reason: 'This file is too large to clean safely in the browser.' };
  const bytes = new Uint8Array(await awaitAbortable(blob.arrayBuffer(), signal));
  if (signal?.aborted) throw new UnalteredError('ABORTED', 'Cancelled.');
  const result = cleanBytes(kind, bytes);
  if (result.kind !== 'cleaned') return result;
  const { output, ...report } = result;
  return { ...report, format: kind, output: new Blob([output as BlobPart], { type: MIME[kind] }) };
}

export { detectBlob, detectKind } from './detect';
export type { FileKind } from './detect';
export { EXIF_KINDS } from './exif';
export { cleanMp3, cleanWav, selfCheckAudio } from './audio';
export { cleanJpeg, selfCheckJpeg } from './jpeg';
export { cleanPng, selfCheckPng, crc32 } from './png';
