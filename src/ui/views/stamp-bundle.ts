// Batch downloads for the Stamp view: names that keep every copy paired with its receipt, and a ZIP built on click.
import { createStoredZip, uniqueNames, type ZipEntry } from '../../core/reports/stored-zip';
import { el } from '../dom';
import { cleanedName, downloadLink, revokeOwner } from '../download';

/** A ZIP is assembled in memory next to its sources, so larger sets are downloaded one file at a time. */
export const MAX_BUNDLE_BYTES = 256 * 1024 * 1024;

/**
 * Name of a cleaned copy, unique among the listed files. It is fixed once per copy and used for the single download,
 * the ZIP entry and the receipt, so batch verification can pair them however they were saved.
 */
export function uniqueCopyName(fileName: string, format: 'jpeg' | 'png' | 'wav' | 'mp3', taken: readonly string[]): string {
  const plain = cleanedName(fileName, format);
  const suffix = plain.slice(plain.lastIndexOf('-cleaned.'));
  const unused = (name: string): string => uniqueNames([...taken, name], suffix)[taken.length]!;
  if (unused(plain) === plain) return plain;
  // Shorten first so that the number never pushes the name past the limit that keeps "<name>.ots" intact.
  const stem = Array.from(plain.slice(0, -suffix.length)).slice(0, 170).join('');
  return unused(stem + suffix);
}

/** Start a download of an archive made on demand. It can be large, so its handle is released soon afterwards. */
export function saveZip(fileName: string, entries: readonly ZipEntry[]): void {
  const blob = new Blob([createStoredZip(entries) as BlobPart], { type: 'application/zip' });
  const owner = {};
  const link = downloadLink('', fileName, blob, 'application/zip', undefined, { owner, key: 'zip' });
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => revokeOwner(owner), 60_000);
}

export function tooLargeToBundle(sizes: readonly number[]): boolean {
  return sizes.reduce((sum, n) => sum + n, 0) > MAX_BUNDLE_BYTES;
}

export function bundleButton(id: string, label: string, onclick: () => void, disabled = false): HTMLButtonElement {
  return el('button', { type: 'button', class: 'button', id, disabled, onclick }, label);
}
