// File access and fixed error text shared by the CLI commands. Nothing here echoes a path (SR-8).
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, unlink, type FileHandle } from 'node:fs/promises';
import { equalBytes, toHex } from '../core/bytes';
import { UnalteredError } from '../core/errors';
import { CHUNK_SIZE, CROSS_CHECK_MAX, hashSource, type ChunkSource } from '../core/hash/stream';
import { LIMITS } from '../core/ots';

export const NOT_REGULAR = 'not a regular file';
export const SIZE_CHANGED = 'the file size changed while reading';
export const CHANGED = 'the file changed while reading';
export const CONTROL_NAME = 'the file name contains control characters';
export const OUTPUT_EXISTS = 'the output file already exists';
export const EVIDENCE_LIMIT = 'evidence inputs exceed 16 MiB combined';
export const DUPLICATE_PATHS = 'duplicate file paths are ambiguous';
export const BATCH_SIZE = 'choose between 1 and 50 files';
export const NOT_WRITABLE = 'the output folder is not writable';
export const HASH_MISMATCH = 'internal error: two SHA-256 implementations disagree';
const KNOWN = new Set([NOT_REGULAR, SIZE_CHANGED, CHANGED, CONTROL_NAME, OUTPUT_EXISTS, EVIDENCE_LIMIT, DUPLICATE_PATHS, BATCH_SIZE, NOT_WRITABLE, HASH_MISMATCH]);
export const cliError = (code: string): Error => Object.assign(new Error(code), { code });

/** Generic message only (SR-8): never echo paths or stack traces from lower layers. */
export function safeError(e: unknown): string {
  const code = e instanceof Error && 'code' in e ? (e as { code?: string }).code : undefined;
  if (code === 'ENOENT') return 'file not found';
  if (code === 'EEXIST') return OUTPUT_EXISTS;
  return code !== undefined && KNOWN.has(code) ? code : 'could not complete the operation';
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new UnalteredError('ABORTED', 'Cancelled.');
}

/** An idle FIFO blocks a normal open before fstat can reject it. Check the opened descriptor without waiting for a writer. */
export async function openRegular(path: string): Promise<FileHandle> {
  const fh = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    if (!(await fh.stat()).isFile()) throw cliError(NOT_REGULAR);
    return fh;
  } catch (e) {
    await fh.close();
    throw e;
  }
}

async function fill(fh: FileHandle, buf: Uint8Array, start: number): Promise<void> {
  let got = 0;
  while (got < buf.length) {
    const { bytesRead } = await fh.read(buf, got, buf.length - got, start + got);
    if (bytesRead === 0) throw cliError(SIZE_CHANGED);
    got += bytesRead;
  }
}

/**
 * Runs `read` over a file's stated size and fails if the file was not exactly that, unchanged, the whole time.
 * Pipes and devices report a size that is not their content length; hashing that many bytes would print the
 * fingerprint of empty or partial input as if it were the file's. Procfs files and files that grow while being read
 * pass the type check and are caught by the end-of-file probe. A same-size rewrite during the read passes both and
 * would yield a mix of old and new bytes that never existed as one file; its write changes mtime/ctime (browsers'
 * File reads fail the same way).
 */
async function unchanged<T>(path: string, read: (fh: FileHandle, size: number) => Promise<T>): Promise<T> {
  const fh = await openRegular(path);
  try {
    const info = await fh.stat({ bigint: true });
    if (!info.isFile()) throw cliError(NOT_REGULAR);
    const size = Number(info.size);
    const result = await read(fh, size);
    if ((await fh.read(new Uint8Array(1), 0, 1, size)).bytesRead !== 0) throw cliError(SIZE_CHANGED);
    const now = await fh.stat({ bigint: true });
    if (now.mtimeNs !== info.mtimeNs || now.ctimeNs !== info.ctimeNs || now.size !== info.size) throw cliError(CHANGED);
    return result;
  } finally {
    await fh.close();
  }
}

/**
 * Streams a file in chunks so memory stays flat regardless of size (FR-1). The digest comes from node:crypto, several
 * times faster than the JavaScript implementation; up to 64 MiB it must also agree with @noble/hashes, the same
 * runtime differential check the browser makes against WebCrypto.
 */
export function hashFile(path: string, signal?: AbortSignal): Promise<{ hex: string; digest: Uint8Array }> {
  return unchanged(path, async (fh, size) => {
    const native = createHash('sha256');
    const finish = (): { hex: string; digest: Uint8Array } => {
      const digest = new Uint8Array(native.digest());
      return { hex: toHex(digest), digest };
    };
    throwIfAborted(signal);
    if (size > CROSS_CHECK_MAX) {
      const buf = new Uint8Array(CHUNK_SIZE);
      for (let start = 0; start < size; start += CHUNK_SIZE) {
        const chunk = buf.subarray(0, Math.min(CHUNK_SIZE, size - start));
        await fill(fh, chunk, start);
        throwIfAborted(signal);
        native.update(chunk);
      }
      return finish();
    }
    const src: ChunkSource = {
      size,
      slice: (start, end) => ({
        arrayBuffer: async () => {
          const buf = new Uint8Array(end - start);
          await fill(fh, buf, start);
          native.update(buf);
          return buf.buffer;
        },
      }),
    };
    const noble = await hashSource(src, { signal });
    if (!noble) throw new UnalteredError('ABORTED', 'Cancelled.');
    const result = finish();
    if (!equalBytes(result.digest, noble.digest)) throw cliError(HASH_MISMATCH);
    return result;
  });
}

/** The whole of a file whose size the caller has already bounded, with the same change detection as hashing. */
export function readUnchanged(path: string, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  return unchanged(path, async (fh, size) => {
    if (size > limit) throw cliError(SIZE_CHANGED);
    const buf = new Uint8Array(size);
    await fill(fh, buf, 0);
    return buf;
  });
}

/** One extra byte detects oversized regular files without unbounded allocation or waiting on an idle FIFO. */
export async function readBounded(path: string, limit: number): Promise<Uint8Array> {
  const fh = await openRegular(path);
  try {
    const buf = new Uint8Array(limit + 1);
    let got = 0;
    while (got < buf.length) {
      const { bytesRead } = await fh.read(buf, got, buf.length - got, got);
      if (bytesRead === 0) break;
      got += bytesRead;
    }
    return buf.subarray(0, got);
  } finally {
    await fh.close();
  }
}

/**
 * Reads a receipt without loading more than one byte past the parser limit, like the browser's size check:
 * an oversized receipt reaches the core with `maxInputBytes + 1` bytes and is rejected there with its usual message.
 */
export async function readReceipt(path: string): Promise<Uint8Array> {
  return readBounded(path, LIMITS.maxInputBytes);
}

const exists = (path: string): Promise<boolean> => lstat(path).then(() => true, () => false);

/** Where `upgrade` writes. The name is kept as it is, unlike a browser download, so `defaultReceipt` finds it again. */
export const upgradedPath = (receipt: string): string => `${receipt.replace(/\.ots$/i, '')}.upgraded.ots`;

/**
 * The receipt used when none is named: `<file>.ots`, or `<file>.upgraded.ots` when only that exists, as in the browser's
 * batch pairing. With both, the plain one is used and `newer` names the other, because the names alone do not show that
 * they belong to the same stamp.
 */
export async function defaultReceipt(file: string): Promise<{ path: string; newer?: string }> {
  const plain = `${file}.ots`;
  const upgraded = upgradedPath(plain);
  if (!(await exists(upgraded))) return { path: plain };
  return (await exists(plain)) ? { path: plain, newer: upgraded } : { path: upgraded };
}

/** Refuses up front anything already at an output path, a dangling link included. The write is exclusive as well. */
export async function assertAbsent(path: string): Promise<void> {
  try {
    await lstat(path);
  } catch (e) {
    if ((e as { code?: string }).code === 'ENOENT') return;
    throw e;
  }
  throw cliError(OUTPUT_EXISTS);
}

/** Creates the file exclusively; a failed write removes the partial file so no truncated output is left behind. */
export async function writeNew(path: string, data: Uint8Array): Promise<void> {
  const fh = await open(path, 'wx');
  try {
    await fh.writeFile(data);
    await fh.close();
  } catch (e) {
    await fh.close().catch(() => undefined);
    await unlink(path).catch(() => undefined);
    throw e;
  }
}
