// The commands that create files: stamp, upgrade and clean (ADR-015). Same core, allowlist and receipt format as the
// web app. Outputs are always new files; inputs are opened read-only.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { sha256 } from '@noble/hashes/sha2.js';
import { equalBytes, groupHex, toHex } from '../core/bytes';
import { isAbort, UnalteredError } from '../core/errors';
import { CROSS_CHECK_MAX } from '../core/hash/stream';
import { calendarsOf, collectAttestations, createUpgradeSession, defaultStampConfig, parseProof, stampBatch, upgrade, type CalendarResult, type DetachedProof, type UpgradeResult } from '../core/ots';
import { MAX_STAMP_FILES } from '../core/ots/calendar';
import { detectKind, MAX_STRIP_BYTES, stripMetadata, type FileKind, type StripOutcome } from '../core/strip';
import { upgradedName } from '../ui/download';
import {
  assertAbsent, BATCH_SIZE, cliError, CONTROL_NAME, DUPLICATE_PATHS, HASH_MISMATCH, hashFile, NOT_WRITABLE, openRegular, readBounded,
  readReceipt, readUnchanged, safeError, throwIfAborted, writeNew,
} from './files';
import { lineSafe, options, type CliIO } from './text';

const STAMP_WARNING = 'Pending: not yet proof. Keep each file and its .ots receipt together; nothing else holds a copy.';
const NOT_WRITTEN_WARNING = 'No receipt was written, so nothing is timestamped. Fix the cause and stamp again.';
const UPGRADE_WARNING = 'Upgrading is not verification. Run verify on the file with the upgraded receipt.';

const where = (i: number, n: number): string => (n > 1 ? `file ${i + 1} of ${n}: ` : '');

/** Outcome text that may carry bytes from a file or a receipt must not drive the terminal. */
// eslint-disable-next-line no-control-regex
const plain = (s: string): string => s.replace(/[\x00-\x1f\x7f-\x9f]/g, '?');

/** `answered` words a success: a submission is accepted, a lookup is merely answered. */
function calendarLine(c: CalendarResult, answered: 'accepted' | 'answered'): string {
  if (!c.ok) return `  ${plain(c.url)}: failed (${c.error ?? ''})\n`;
  return `  ${plain(c.url)}: ${c.error ?? answered}\n`;
}

function checkPaths(paths: readonly string[], outputs: readonly string[]): void {
  if (paths.length > MAX_STAMP_FILES) throw cliError(BATCH_SIZE);
  if ([...paths, ...outputs].some((p) => !lineSafe(p))) throw cliError(CONTROL_NAME);
  for (const list of [paths, outputs]) {
    if (new Set(list.map((p) => resolve(p))).size !== list.length) throw cliError(DUPLICATE_PATHS);
  }
}

/**
 * A signal that arrives during synchronous work is only queued; its listener runs when the event loop next polls. Two
 * turns of setImmediate always include a poll, so an abort check after this cannot miss it.
 */
async function deliverSignals(): Promise<void> {
  await new Promise(setImmediate);
  await new Promise(setImmediate);
}

/** The same differential check as hashFile, for bytes already in memory. */
function digestOf(data: Uint8Array): Uint8Array {
  const digest = new Uint8Array(createHash('sha256').update(data).digest());
  if (data.length <= CROSS_CHECK_MAX && !equalBytes(digest, sha256(data))) throw cliError(HASH_MISMATCH);
  return digest;
}

const CLEANABLE = new Set<FileKind>(['jpeg', 'png', 'wav', 'mp3']);
const HIDDEN_ONLY = new Set<FileKind>(['gif', 'webp', 'heic', 'pdf', 'video', 'zip']);

async function fileKind(path: string): Promise<{ kind: FileKind; head: Uint8Array<ArrayBuffer> }> {
  const head = new Uint8Array((await readBounded(path, 15)).subarray(0, 16));
  return { kind: detectKind(head), head };
}

export async function stampCommand(args: readonly string[], io: CliIO, signal?: AbortSignal): Promise<number | null> {
  const parsed = options(args);
  if (!parsed || parsed.rest.length === 0) return null;
  const files = parsed.rest;
  const receipts = files.map((f) => `${f}.ots`);
  checkPaths(files, receipts);
  // Everything that can fail locally fails here, before a calendar is contacted.
  const digests: Uint8Array[] = [];
  const kinds: FileKind[] = [];
  for (const [i, file] of files.entries()) {
    try {
      await assertAbsent(receipts[i]!);
      digests.push((await hashFile(file, signal)).digest);
      kinds.push((await fileKind(file)).kind);
      await access(dirname(resolve(file)), constants.W_OK).catch(() => { throw cliError(NOT_WRITABLE); });
    } catch (e) {
      if (isAbort(e)) throw e;
      io.err(`error: ${where(i, files.length)}${safeError(e)}\n`);
      return 1;
    }
  }

  let proofs: Uint8Array[];
  let calendars: CalendarResult[];
  try {
    ({ proofs, calendars } = await stampBatch(digests, { ...defaultStampConfig(), signal }));
  } catch (e) {
    if (isAbort(e) || !(e instanceof UnalteredError)) throw e;
    const tried = calendarsOf(e) ?? [];
    if (parsed.json) io.out(JSON.stringify({ format: 'UNALTERED-STAMP/1', status: 'FAILED', error: e.message, calendars: tried }, null, 2) + '\n');
    else io.out(tried.map((c) => calendarLine(c, 'accepted')).join(''));
    io.err(`error: ${e.message} No receipt was written.\n`);
    return 6;
  }
  throwIfAborted(signal);

  // No abort checks from here: the calendars have accepted, and each receipt is small and written whole.
  const items: { file: string; sha256: string; receipt: string; written: boolean; error?: string }[] = [];
  for (const [i, file] of files.entries()) {
    const item = { file, sha256: toHex(digests[i]!), receipt: receipts[i]! };
    try {
      await writeNew(item.receipt, proofs[i]!);
      items.push({ ...item, written: true });
    } catch (e) {
      const error = safeError(e);
      items.push({ ...item, written: false, error });
      io.err(`error: ${where(i, files.length)}the receipt was not written: ${error}\n`);
    }
  }
  const written = items.filter((it) => it.written).length;
  const failed = written < items.length;
  // With no receipt on disk the proofs are gone, so nothing is pending for the user.
  const status = written === 0 ? 'NOT_WRITTEN' : failed ? 'PARTIAL' : 'PENDING';
  const warning = written === 0 ? NOT_WRITTEN_WARNING : STAMP_WARNING;

  if (parsed.json) {
    io.out(JSON.stringify({ format: 'UNALTERED-STAMP/1', status, items, calendars, warning }, null, 2) + '\n');
  } else {
    for (const it of items) {
      io.out(`${it.file}\n  sha-256: ${groupHex(it.sha256)}\n  receipt: ${it.written ? it.receipt : `NOT WRITTEN (${it.error})`}\n`);
    }
    io.out(`calendars:\n${calendars.map((c) => calendarLine(c, 'accepted')).join('')}`);
    io.out(`status: ${status}\n${warning}\n`);
    if (status === 'PARTIAL') io.out('Stamp the files marked NOT WRITTEN again.\n');
    if (written > 0) io.out('In a few hours run: upgrade <file>.ots, then verify.\n');
  }
  for (const [i, kind] of kinds.entries()) {
    if (!items[i]!.written) continue;
    if (CLEANABLE.has(kind)) {
      io.err(`note: ${files[i]} may hold hidden data (location, camera, names). The receipt covers the file as is; "clean <file> <out>" makes a cleaned copy, which needs its own stamp.\n`);
    } else if (HIDDEN_ONLY.has(kind)) {
      io.err(`note: ${files[i]} may hold hidden data that this tool cannot remove. The receipt covers the file as is.\n`);
    }
  }
  return failed ? 8 : 0;
}

type UpgradeState = 'BITCOIN_ADDED' | 'BITCOIN_PRESENT' | 'PENDING' | 'CALENDAR_FAILED' | 'UNKNOWN_CALENDAR' | 'ERROR';

const UPGRADE_TEXT: Record<Exclude<UpgradeState, 'ERROR'>, string> = {
  BITCOIN_ADDED: 'Bitcoin data added (not verified)',
  BITCOIN_PRESENT: 'Bitcoin data already present (not verified)',
  PENDING: 'still pending: not yet proof',
  CALENDAR_FAILED: 'calendar failed: the receipt is still pending',
  UNKNOWN_CALENDAR: 'unknown calendar, not contacted: the receipt is still pending',
};

interface UpgradeItem {
  receipt: string;
  result: UpgradeState;
  output: string | null;
  bitcoinHeights: number[];
  calendars: CalendarResult[];
  unknownCalendars: string[];
  error?: string;
}

function bitcoinClaims(proof: DetachedProof): Map<string, number> {
  const found = new Map<string, number>();
  for (const { node, attestation } of collectAttestations(proof.root)) {
    if (attestation.kind === 'bitcoin') found.set(`${attestation.height}:${toHex(node.msg)}`, attestation.height);
  }
  return found;
}

function upgradeState(before: Map<string, number>, after: Map<string, number>, r: UpgradeResult): UpgradeState {
  if ([...after.keys()].some((k) => !before.has(k))) return 'BITCOIN_ADDED';
  if (after.size > 0) return 'BITCOIN_PRESENT';
  if (r.calendars.some((c) => c.ok)) return 'PENDING';
  if (r.calendars.length > 0) return 'CALENDAR_FAILED';
  return r.unknownCalendars.length > 0 ? 'UNKNOWN_CALENDAR' : 'PENDING';
}

export async function upgradeCommand(args: readonly string[], io: CliIO, signal?: AbortSignal): Promise<number | null> {
  const parsed = options(args);
  if (!parsed || parsed.rest.length === 0) return null;
  const inputs = parsed.rest;
  const outputs = inputs.map((p) => join(dirname(p), upgradedName(basename(p))));
  checkPaths(inputs, outputs);
  const session = createUpgradeSession();
  const items: UpgradeItem[] = [];
  try {
    for (const [i, receipt] of inputs.entries()) {
      throwIfAborted(signal);
      const item: UpgradeItem = { receipt, result: 'ERROR', output: null, bitcoinHeights: [], calendars: [], unknownCalendars: [] };
      try {
        const ots = await readReceipt(receipt);
        const before = bitcoinClaims(parseProof(ots));
        const r = await upgrade(ots, { ...defaultStampConfig(), signal, session });
        throwIfAborted(signal);
        const after = bitcoinClaims(parseProof(r.ots));
        item.result = upgradeState(before, after, r);
        item.bitcoinHeights = [...new Set(after.values())].sort((a, b) => a - b);
        item.calendars = r.calendars;
        item.unknownCalendars = r.unknownCalendars;
        if (r.changed) {
          await writeNew(outputs[i]!, r.ots);
          item.output = outputs[i]!;
        }
      } catch (e) {
        if (isAbort(e)) throw e;
        // Core parser messages are fixed, path-free text shared with the browser.
        item.error = e instanceof UnalteredError ? e.message : safeError(e);
      }
      items.push(item);
    }
  } catch (e) {
    // Receipts already upgraded stay (each is complete). Name them, or a re-run only says the output exists.
    for (const it of items) if (it.output) io.err(`note: wrote ${it.output} before the interrupt\n`);
    throw e;
  }

  const failed = items.some((it) => it.error !== undefined || it.result === 'CALENDAR_FAILED' || it.result === 'UNKNOWN_CALENDAR');
  const pending = items.some((it) => it.result === 'PENDING');
  if (parsed.json) {
    io.out(JSON.stringify({ format: 'UNALTERED-UPGRADE/1', items, warning: UPGRADE_WARNING }, null, 2) + '\n');
  } else {
    for (const it of items) {
      const claim = it.bitcoinHeights.length ? `, claimed block ${it.bitcoinHeights.join(', ')}` : '';
      io.out(`${it.receipt}: ${it.result === 'ERROR' ? `ERROR (${it.error})` : `${UPGRADE_TEXT[it.result]}${claim}`}\n`);
      io.out(it.calendars.map((c) => calendarLine(c, 'answered')).join(''));
      for (const url of it.unknownCalendars) io.out(`  ${plain(url)}: unknown calendar, not contacted\n`);
      if (it.output) io.out(`  wrote ${it.output}\n`);
      else if (it.result !== 'ERROR') io.out(it.error ? `  upgraded receipt NOT WRITTEN (${it.error})\n` : '  no change, nothing written\n');
    }
    io.out(`${UPGRADE_WARNING}\n`);
  }
  return failed ? 8 : pending ? 2 : 0;
}

/**
 * For a core that does not report colorProfileRemoved: PNG names the profile, but JPEG's APP2 label also covers
 * multi-picture data, so the ICC marker must be in the input as well.
 */
function removedColorProfile(removed: readonly string[], input: Uint8Array): boolean {
  if (removed.includes('Colour profile')) return true;
  return removed.includes('Colour profile / multi-picture data (APP2)') && Buffer.from(input).includes('ICC_PROFILE\0');
}

export async function cleanCommand(args: readonly string[], io: CliIO, signal?: AbortSignal): Promise<number | null> {
  const parsed = options(args);
  if (!parsed || parsed.rest.length !== 2) return null;
  const [file, out] = parsed.rest as [string, string];
  if (!lineSafe(out)) throw cliError(CONTROL_NAME);
  await assertAbsent(out);

  const fh = await openRegular(file);
  let size: number;
  try {
    size = (await fh.stat()).size;
  } finally {
    await fh.close();
  }
  // The type is read first so that a large file of an unsupported type is never loaded.
  const { kind, head } = await fileKind(file);
  let outcome: StripOutcome;
  let input = head;
  if (!CLEANABLE.has(kind)) outcome = await stripMetadata(new Blob([head]), signal);
  else if (size > MAX_STRIP_BYTES) outcome = { kind: 'rejected', reason: 'The file is too large to clean (256 MiB limit).' };
  else outcome = await stripMetadata(new Blob([(input = await readUnchanged(file, MAX_STRIP_BYTES))]), signal);

  if (outcome.kind !== 'cleaned') {
    if (parsed.json) io.out(JSON.stringify({ format: 'UNALTERED-CLEAN/1', status: outcome.kind.toUpperCase(), reason: outcome.reason }, null, 2) + '\n');
    io.err(`error: ${outcome.reason} Nothing was written.\n`);
    return outcome.kind === 'unsupported' ? 3 : 4;
  }
  const data = new Uint8Array(await outcome.output.arrayBuffer());
  const digest = toHex(digestOf(data));
  await deliverSignals();
  throwIfAborted(signal);
  await writeNew(out, data);
  await deliverSignals();
  if (signal?.aborted) {
    // Interrupted while writing: the copy is complete, but an interrupted run leaves no output. We created it just now.
    await unlink(out).catch(() => undefined);
    throwIfAborted(signal);
  }

  const removed = outcome.removed.map(plain);
  const colorProfileRemoved = (outcome as { colorProfileRemoved?: boolean }).colorProfileRemoved ?? removedColorProfile(outcome.removed, input);
  const notes: string[] = [];
  if (outcome.orientation !== undefined && outcome.orientation !== 1) notes.push('The original was stored rotated; the cleaned copy may be displayed differently.');
  if (colorProfileRemoved) notes.push('A colour profile was removed; colours may look different.');
  notes.push(`Only hidden metadata is removed. What the picture or recording itself shows or says is unchanged${colorProfileRemoved ? ', apart from how its colours may be displayed' : ''}.`);
  if (parsed.json) {
    io.out(JSON.stringify({ format: 'UNALTERED-CLEAN/1', status: 'CLEANED', type: outcome.format, output: out, sha256: digest, bytes: data.length, removed, orientation: outcome.orientation ?? null, colorProfileRemoved, notes }, null, 2) + '\n');
  } else {
    io.out(`wrote cleaned copy: ${out} (${data.length} bytes)\nsha-256: ${groupHex(digest)}\n`);
    io.out(removed.length ? `removed:\n${removed.map((r) => `  ${r}\n`).join('')}` : 'removed: no hidden data found\n');
    io.out(notes.map((n) => `note: ${n}\n`).join(''));
  }
  return 0;
}
