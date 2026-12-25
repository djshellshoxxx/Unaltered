// Command line (SPEC "CLI verifier", ADR-015): the same core as the web app, for scripts and for working without a
// browser. Pure of process globals so it can be tested; main.ts wires it to the real process.
import { sha256 } from '@noble/hashes/sha2.js';
import { equalBytes, fromHex, groupHex, toHex } from '../core/bytes';
import { isAbort, UnalteredError } from '../core/errors';
import { collectAttestations, defaultVerifyConfig, isBuiltInCalendar, parseProof, verify, type DetachedProof, type VerifyConfig, type VerifyReport, type VerifyState } from '../core/ots';
import { checkTrustedHeader, verifyWithTrustedHeader, type TrustedHeaderEvidence, type TrustedHeaderState } from '../core/ots/trusted-header';
import { pairEvidenceFiles } from '../core/reports/batch-pair';
import { createBatchReportJson, summarizeBatch } from '../core/reports/batch-report';
import { verifyBatch } from '../core/reports/batch-verify';
import { createEvidenceZip } from '../core/reports/evidence-zip';
import { createVerificationReportJson, parseSavedHeaderEvidence } from '../core/reports/verification';
import { cleanCommand, stampCommand, upgradeCommand } from './client';
import {
  BATCH_SIZE, cliError, CONTROL_NAME, defaultReceipt, DUPLICATE_PATHS, EVIDENCE_LIMIT, hashFile, openRegular, readBounded, readReceipt,
  safeError, throwIfAborted, writeNew,
} from './files';
import { lineSafe, options, printableName, type CliIO } from './text';

export { readReceipt } from './files';
export type { CliIO } from './text';

declare const __CLI_VERSION__: string | undefined;
const VERSION = typeof __CLI_VERSION__ === 'string' ? __CLI_VERSION__ : 'dev';

export const EXIT: Record<VerifyState, number> = {
  VERIFIED: 0,
  PENDING: 2,
  NO_MATCH_FILE: 3,
  INVALID_PROOF: 4,
  SOURCES_DISAGREE: 5,
  UNREACHABLE: 6,
};
const USAGE = `unaltered <command>
  hash <file>...              print the SHA-256 fingerprint of each file
  stamp <file>...             timestamp 1-50 files; writes <file>.ots (pending); never overwrites; uses the network
  upgrade <receipt.ots>...    fetch Bitcoin data for 1-50 receipts; writes <name>.upgraded.ots; not a verification
  clean <file> <out>          write a copy without hidden metadata (JPEG, PNG, WAV, MP3); never overwrites
  verify <file> [receipt.ots] verify a receipt (default: <file>.ots, or <file>.upgraded.ots if only that exists)
  batch <file>...             verify 1-50 files independently, each against its default receipt; if that one is
                             pending, also against <file>.upgraded.ots
  inspect <receipt.ots>       summarise a receipt offline; does not check the file or Bitcoin
  evidence <file> <receipt.ots> <out.zip>
                             write the browser's evidence ZIP (16 MiB limit); never overwrites; no verification
  verify-offline <file> <receipt.ots> <height> <block-hash> <header.hex>
                             compare with explicitly trusted header evidence; no network or chain check
  verify-offline <file> <receipt.ots> <report.json>
                             the same, with the header from a verification report you saved and trust
  --help, --version
options, before the paths (not hash or evidence): --json prints JSON (verify: the browser's report format);
  -- ends options, so a following path may start with --
exit codes for hash: 0 every file hashed, 1 usage/other
exit codes for stamp: 0 receipts written (pending), 6 too few calendars accepted (nothing written),
  8 a receipt could not be written (status PARTIAL, or NOT_WRITTEN if none was), 1 usage/other
exit codes for upgrade: 0 every receipt has Bitcoin data, 2 none failed but some still pending,
  8 a receipt failed (no calendar answered, only unknown calendars, or an error); a single failed calendar
  is only listed, 1 usage/other
exit codes for clean: 0 cleaned copy written, 3 unsupported type or over 256 MiB, 4 rejected file, 1 usage/other
exit codes for verify: 0 verified, 2 pending, 3 file differs, 4 invalid receipt, 5 sources disagree, 6 unreachable, 1 usage/other
exit codes for batch: 0 every file verified, 2 none failed but some pending, 8 one or more not verified, 1 usage/other
exit codes for inspect: 0 receipt readable (not a verification), 4 invalid receipt, 1 usage/other
exit codes for evidence: 0 bundle written, 3 receipt is for another file, 4 invalid receipt, 1 usage/other
exit codes for verify-offline: 0 supplied header matched, 2 pending, 3 file differs, 4 invalid receipt,
  5 header Merkle root differs, 6 supplied height absent, 7 invalid header evidence, 1 usage/other
exit codes when interrupted: 130 (Ctrl-C), 143 (SIGTERM); no partial output file is left
`;

const OFFLINE_EXIT: Record<TrustedHeaderState, number> = {
  MATCHED_TRUSTED_HEADER: 0, PENDING: 2, NO_MATCH_FILE: 3, INVALID_PROOF: 4,
  NO_MATCH_HEADER: 5, MISSING_HEADER: 6, INVALID_HEADER: 7,
};

/** Same bound as the browser's evidence download (src/core/reports/evidence-zip.ts). */
const EVIDENCE_MAX_BYTES = 16 * 1024 * 1024;
const BATCH_MAX = 50;

const verifyConfig = (signal: AbortSignal | undefined): VerifyConfig => ({ ...defaultVerifyConfig(), signal });

/** Parser messages are fixed, path-free text shared with the browser; anything else stays generic. */
function receiptError(e: unknown): string {
  return e instanceof UnalteredError ? e.message : 'The receipt could not be read.';
}

/**
 * A `hash` output line that GNU `sha256sum -c` reads back as the same name. A name from a shell glob is
 * attacker-controlled: printed raw, a newline would add a forged checksum line and a carriage return could overwrite
 * the fingerprint on the terminal. These are escaped as sha256sum does: the line starts with `\`, and `\`, newline and
 * CR become `\\`, `\n`, `\r`. Any other name is printed as is, because `sha256sum -c` reads a line without the leading
 * `\` literally: a Windows path keeps its `\` separators and the line starts with the fingerprint.
 */
function checksumLine(hex: string, name: string): string {
  if (!name.includes('\n') && !name.includes('\r')) return `${hex}  ${name}\n`;
  return `\\${hex}  ${name.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('\r', '\\r')}\n`;
}

function bitcoinLine(report: VerifyReport): string {
  return report.bitcoin ? `bitcoin block ${report.bitcoin.height}, ${report.bitcoin.blockTimeUtc} (no later than about this time)\nsources: ${report.bitcoin.sourcesAgreeing.join(', ')}\n` : '';
}

/** FR-8: a verified result says what it relies on. */
const TRUST_LINE = 'trust level: L1, explorer check. It relies on these independent explorers not being wrong together. For important cases, verify with the reference client and your own Bitcoin node.\n';

function pendingLine(calendars: readonly string[] | undefined): string {
  if (!calendars?.length) return '';
  return `pending at: ${calendars.map((c) => (isBuiltInCalendar(c) ? c : `${c} (unknown calendar, never contacted by this app)`)).join(', ')}\n`;
}

/** On stderr, so JSON output stays one document. */
function newerNote(newer: string | undefined, io: CliIO): void {
  if (newer !== undefined) io.err(`note: ${lineSafe(newer) ? newer : 'an upgraded receipt'} also exists and was not checked; name it to check it\n`);
}

async function verifyCommand(args: readonly string[], io: CliIO, signal?: AbortSignal): Promise<number | null> {
  const parsed = options(args);
  if (!parsed || parsed.rest.length < 1 || parsed.rest.length > 2) return null;
  const [file, receipt] = parsed.rest as [string, string | undefined];
  // Receipt first, as in the browser: a missing or oversized receipt is reported before a long hash.
  const chosen = receipt === undefined ? await defaultReceipt(file) : { path: receipt };
  const ots = await readReceipt(chosen.path);
  const { hex, digest } = await hashFile(file, signal);
  const report = await verify(digest, ots, verifyConfig(signal));
  throwIfAborted(signal);
  if (report.state === 'PENDING') newerNote(chosen.newer, io);
  if (parsed.json) {
    io.out(createVerificationReportJson(hex, report));
    return EXIT[report.state];
  }
  io.out(`file sha-256: ${groupHex(hex)}\nresult: ${report.state}\n${report.detail}\n`);
  io.out(bitcoinLine(report));
  if (report.state === 'VERIFIED') io.out(TRUST_LINE);
  io.out(pendingLine(report.pendingCalendars));
  return EXIT[report.state];
}

async function batchCommand(args: readonly string[], io: CliIO, signal?: AbortSignal): Promise<number | null> {
  const parsed = options(args);
  if (!parsed || parsed.rest.length === 0) return null;
  const files = parsed.rest;
  if (files.length > BATCH_MAX) throw cliError(BATCH_SIZE);
  if (files.some((f) => !lineSafe(f) || !lineSafe(`${f}.ots`))) throw cliError(CONTROL_NAME);
  try {
    pairEvidenceFiles(files, files.map((f) => `${f}.ots`));
  } catch {
    throw cliError(DUPLICATE_PATHS);
  }
  const pairs = await Promise.all(files.map(async (fileName) => {
    const { path, newer } = await defaultReceipt(fileName);
    return { fileName, receiptName: path, newer, unhelpful: undefined as string | undefined };
  }));
  const hexes = new Map<string, string>();
  // One set of explorer sources for the run: receipts that share a block ask each explorer for it once.
  const cfg = verifyConfig(signal);
  const results = await verifyBatch(pairs, async (pair) => {
    try {
      const ots = await readReceipt(pair.receiptName);
      const { hex, digest } = await hashFile(pair.fileName, signal);
      hexes.set(pair.fileName, hex);
      const report = await verify(digest, ots, cfg);
      if (report.state !== 'PENDING' || pair.newer === undefined) return report;
      // `upgrade` leaves the pending receipt beside the upgraded one. A batch cannot name receipts, so it looks at both.
      const upgraded = await readReceipt(pair.newer).then((bytes) => verify(digest, bytes, cfg), () => null);
      if (upgraded === null || upgraded.state === 'PENDING' || upgraded.state === 'NO_MATCH_FILE') {
        pair.unhelpful = pair.newer;
        return report;
      }
      pair.receiptName = pair.newer;
      return upgraded;
    } catch (e) {
      throw new Error(safeError(e), { cause: e });
    }
  }, signal);
  // An interrupted batch is incomplete; a summary of it could read as a result for every file.
  throwIfAborted(signal);
  const { verified, pending, notVerified } = summarizeBatch(results);
  if (parsed.json) {
    io.out(createBatchReportJson(results, (name) => hexes.get(name)));
  } else {
    for (const r of results) {
      if (r.status === 'ERROR') {
        io.out(`${r.input.fileName}: ERROR (${r.error})\n`);
        continue;
      }
      io.out(`${r.input.fileName}: ${r.status}\n`);
      if (r.input.receiptName !== `${r.input.fileName}.ots`) io.out(`  receipt: ${r.input.receiptName}\n`);
      io.out(`  ${r.report.detail}\n`);
      if (r.report.bitcoin) io.out(`  ${bitcoinLine(r.report).trimEnd().replace('\n', '\n  ')}\n`);
      const waiting = pendingLine(r.report.pendingCalendars);
      if (waiting) io.out(`  ${waiting}`);
    }
    if (verified > 0) io.out(TRUST_LINE);
    io.out(`summary: ${verified} verified, ${pending} pending, ${notVerified} not verified\n`);
  }
  for (const r of results) if (r.input.unhelpful !== undefined) io.err(`note: ${r.input.unhelpful} also exists, but is unreadable, pending too or for another file\n`);
  return notVerified > 0 ? 8 : pending > 0 ? 2 : 0;
}

async function inspectCommand(args: readonly string[], io: CliIO): Promise<number | null> {
  const parsed = options(args);
  if (!parsed || parsed.rest.length !== 1) return null;
  const ots = await readReceipt(parsed.rest[0]!);
  let proof: DetachedProof;
  try {
    proof = parseProof(ots);
  } catch (e) {
    io.err(`error: ${receiptError(e)}\n`);
    return 4;
  }
  const atts = collectAttestations(proof.root);
  if (atts.length === 0) {
    io.err('error: The receipt does not commit to anything.\n');
    return 4;
  }
  const heights = [...new Set(atts.flatMap((a) => (a.attestation.kind === 'bitcoin' ? [a.attestation.height] : [])))].sort((a, b) => a - b);
  const pending = [...new Set(atts.flatMap((a) => (a.attestation.kind === 'pending' ? [a.attestation.uri] : [])))];
  const status = heights.length ? 'BITCOIN_ATTESTATION_UNVERIFIED' : 'PENDING';
  const receiptSha256 = toHex(sha256(ots));
  const fileSha256 = toHex(proof.digest);
  if (parsed.json) {
    io.out(JSON.stringify({
      format: 'UNALTERED-RECEIPT-INSPECTION/1',
      receiptSha256, receiptBytes: ots.length, fileSha256, status,
      bitcoinHeights: heights, pendingCalendars: pending,
      verification: 'NOT_PERFORMED',
      warning: 'This inspection reads the receipt only. It does not check the original file or the Bitcoin blockchain; Bitcoin heights are unverified claims made by the receipt. Use verify, or the reference client with your own Bitcoin node.',
    }, null, 2) + '\n');
    return 0;
  }
  io.out(`receipt sha-256: ${groupHex(receiptSha256)}\nreceipt size: ${ots.length} bytes\n` +
    `file sha-256: ${groupHex(fileSha256)} (the file this receipt was made for)\nstatus: ${status}\n`);
  if (heights.length) io.out(`bitcoin attestation heights (claimed, not verified): ${heights.join(', ')}\n`);
  io.out(pendingLine(pending));
  io.out('note: inspection reads the receipt only; the file and the Bitcoin blockchain are not verified. Use verify.\n');
  return 0;
}

/** Reads at most `limit` bytes; one more byte means the input is over the limit. */
async function readEvidenceOriginal(path: string, limit: number): Promise<Uint8Array> {
  const fh = await openRegular(path);
  try {
    if ((await fh.stat()).size > limit) throw cliError(EVIDENCE_LIMIT);
  } finally {
    await fh.close();
  }
  const bytes = await readBounded(path, limit);
  if (bytes.length > limit) throw cliError(EVIDENCE_LIMIT);
  return bytes;
}

async function evidenceCommand(args: readonly string[], io: CliIO, signal?: AbortSignal): Promise<number | null> {
  if (args.length !== 3) return null;
  const [file, receipt, out] = args as [string, string, string];
  if (!printableName(out) || out.includes('\n') || out.includes('\r')) throw cliError(CONTROL_NAME);
  const ots = await readReceipt(receipt);
  let proof: DetachedProof;
  try {
    proof = parseProof(ots);
  } catch (e) {
    io.err(`error: ${receiptError(e)}\n`);
    return 4;
  }
  if (ots.length >= EVIDENCE_MAX_BYTES) throw cliError(EVIDENCE_LIMIT);
  const original = await readEvidenceOriginal(file, EVIDENCE_MAX_BYTES - ots.length);
  if (!equalBytes(sha256(original), proof.digest)) {
    io.err('error: the receipt was made for a different file\n');
    return 3;
  }
  const zip = await createEvidenceZip(original, ots);
  throwIfAborted(signal);
  await writeNew(out, zip);
  io.out(`wrote evidence bundle: ${out} (${zip.length} bytes)\n` +
    `original sha-256: ${groupHex(toHex(proof.digest))}\nreceipt sha-256: ${groupHex(toHex(sha256(ots)))}\n` +
    'verification: NOT_PERFORMED\nnote: the bundle holds exact copies and checksums; it does not establish a Bitcoin timestamp. Verify the original and receipt independently.\n');
  return 0;
}

async function hashCommand(args: readonly string[], io: CliIO, signal?: AbortSignal): Promise<number | null> {
  const files = args[0] === '--' && args.length > 1 ? args.slice(1) : args;
  if (files.length === 0 || files.some((f) => !f)) return null;
  if (files.some((f) => !printableName(f))) throw cliError(CONTROL_NAME);
  let code = 0;
  for (const [i, file] of files.entries()) {
    try {
      const { hex } = await hashFile(file, signal);
      io.out(checksumLine(hex, file));
    } catch (e) {
      if (isAbort(e)) throw e;
      // Like sha256sum, go on with the other files; the position identifies this one without echoing its path.
      io.err(`error: ${files.length > 1 ? `file ${i + 1} of ${files.length}: ` : ''}${safeError(e)}\n`);
      code = 1;
    }
  }
  return code;
}

/** A saved report is a few KiB. */
const MAX_REPORT_BYTES = 64 * 1024;

async function offlineCommand(args: readonly string[], io: CliIO, signal?: AbortSignal): Promise<number | null> {
  const parsed = options(args);
  if (!parsed || parsed.rest.some((a) => !a)) return null;
  const [file, receipt] = parsed.rest as [string, string];
  let evidence: TrustedHeaderEvidence;
  if (parsed.rest.length === 3) {
    const bytes = await readBounded(parsed.rest[2]!, MAX_REPORT_BYTES);
    try {
      if (bytes.length > MAX_REPORT_BYTES) throw new UnalteredError('INPUT_INVALID', 'This is not a valid Unaltered verification report.');
      evidence = parseSavedHeaderEvidence(new TextDecoder().decode(bytes));
    } catch (e) {
      io.err(`error: ${e instanceof UnalteredError ? e.message : 'The report could not be read.'}\n`); return 7;
    }
  } else {
    const [, , height, hashHex, headerPath] = parsed.rest as [string, string, string, string, string];
    if (parsed.rest.length !== 5 || !/^(?:0|[1-9][0-9]{0,9})$/.test(height)) return null;
    const bytes = await readBounded(headerPath, 162); // 160 hex characters plus optional CRLF.
    try {
      const hex = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
      if (bytes.length > 162 || !/^[0-9a-fA-F]{160}$/.test(hex)) throw new Error('invalid header text');
      evidence = { height: Number(height), hashHex, raw: fromHex(hex) };
      checkTrustedHeader(evidence);
    } catch {
      io.err('error: invalid trusted header evidence\n'); return 7;
    }
  }
  const ots = await readReceipt(receipt);
  const { hex, digest } = await hashFile(file, signal);
  const report = verifyWithTrustedHeader(digest, ots, evidence);
  if (parsed.json) {
    io.out(JSON.stringify({
      format: 'UNALTERED-OFFLINE-VERIFICATION/1',
      fileSha256: hex, status: report.state, trust: report.trust, detail: report.detail,
      header: report.bitcoin ?? null,
      warning: 'The block header and its height were supplied by the caller. No network or Bitcoin chain check was made.',
    }, null, 2) + '\n');
  } else {
    io.out(`file sha-256: ${groupHex(hex)}\nresult: ${report.state}\ntrust: ${report.trust}\n${report.detail}\n`);
    if (report.bitcoin) io.out(`supplied header ${report.bitcoin.height}, ${report.bitcoin.hashHex}, ${report.bitcoin.blockTimeUtc} (miner time)\n`);
  }
  return OFFLINE_EXIT[report.state];
}

type Command = (args: readonly string[], io: CliIO, signal?: AbortSignal) => Promise<number | null>;
/** A Map, so an argument such as "constructor" is not looked up on an object. A command returns null for bad usage. */
const COMMANDS = new Map<string, Command>([
  ['hash', hashCommand], ['stamp', stampCommand], ['upgrade', upgradeCommand], ['clean', cleanCommand],
  ['verify', verifyCommand], ['batch', batchCommand], ['inspect', inspectCommand], ['evidence', evidenceCommand],
  ['verify-offline', offlineCommand],
]);

/** `signal` interrupts the run; its reason names the process signal, which sets the exit code. */
export async function run(argv: readonly string[], io: CliIO, signal?: AbortSignal): Promise<number> {
  const [cmd] = argv;
  if (argv.length === 1 && (cmd === '--help' || cmd === '-h')) {
    io.out(USAGE);
    return 0;
  }
  if (argv.length === 1 && cmd === '--version') {
    io.out(`unaltered ${VERSION}\n`);
    return 0;
  }
  try {
    throwIfAborted(signal);
    const handled = await COMMANDS.get(cmd ?? '')?.(argv.slice(1), io, signal);
    if (handled !== undefined && handled !== null) return handled;
  } catch (e) {
    if (signal?.aborted) {
      io.err('error: cancelled\n');
      return signal.reason === 'SIGTERM' ? 143 : 130;
    }
    io.err(`error: ${safeError(e)}\n`);
    return 1;
  }
  io.err(USAGE);
  return 1;
}
