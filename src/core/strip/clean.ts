// The cleaning decision for one supported file. The worker and the page's own thread both run exactly this.
import { cleanMp3, cleanWav, selfCheckAudio } from './audio';
import { cleanJpeg } from './jpeg';
import { cleanPng } from './png';

export type CleanFormat = 'jpeg' | 'png' | 'wav' | 'mp3';

export type CleanResult =
  | { kind: 'cleaned'; output: Uint8Array; removed: string[]; orientation?: number; colorProfileRemoved?: boolean }
  | { kind: 'unsupported'; reason: string }
  | { kind: 'rejected'; reason: string };

export function cleanBytes(format: CleanFormat, bytes: Uint8Array): CleanResult {
  if (format === 'jpeg') return cleanJpeg(bytes);
  if (format === 'png') return cleanPng(bytes);
  const r = format === 'wav' ? cleanWav(bytes) : cleanMp3(bytes);
  const bad = r.kind === 'cleaned' ? selfCheckAudio(format, r.output) : null;
  return bad ? { kind: 'rejected', reason: bad } : r;
}
