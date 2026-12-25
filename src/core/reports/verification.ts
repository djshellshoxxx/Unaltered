import { fromHex } from '../bytes';
import { UnalteredError } from '../errors';
import { blockTimeUtc, MIN_INDEPENDENT_SOURCES } from '../ots/bitcoin';
import { checkTrustedHeader, type TrustedHeaderEvidence } from '../ots/trusted-header';
import type { VerifyReport, VerifyState } from '../ots/verify';

const FORMAT = 'UNALTERED-VERIFICATION-REPORT/1';
const HEX64 = /^[0-9a-f]{64}$/i;

// These core verdicts use file-specific wording when a file was hashed.
const linkDetails: Partial<Record<VerifyState, string>> = {
  VERIFIED: 'The supplied fingerprint matches the receipt and the receipt is anchored in Bitcoin.',
  PENDING: 'The supplied fingerprint matches the receipt. It is not anchored in Bitcoin yet.',
  NO_MATCH_FILE: 'The supplied fingerprint differs from the fingerprint in the receipt.',
};

/** Exported evidence summary, not a signed attestation or a substitute for the .ots receipt. */
export function createVerificationReportJson(fileSha256: string, report: VerifyReport, digestSource: 'file' | 'share-link' = 'file'): string {
  if (!HEX64.test(fileSha256)) throw new Error('Invalid SHA-256 digest');
  if (report.state === 'VERIFIED' && !report.bitcoin)
    throw new Error('Verified status requires Bitcoin evidence');
  const bitcoin = report.state === 'VERIFIED' ? report.bitcoin! : null;
  return JSON.stringify({
    format: FORMAT,
    fileSha256: fileSha256.toLowerCase(),
    digestSource,
    status: report.state,
    bitcoin: bitcoin ? {
      height: bitcoin.height,
      blockHash: bitcoin.blockHash,
      blockTimeUtc: bitcoin.blockTimeUtc,
      sourcesAgreeing: [...bitcoin.sourcesAgreeing],
      headerHex: bitcoin.headerHex, // Left out of the JSON when undefined.
    } : null,
    pendingCalendars: report.pendingCalendars ?? [],
    sourcesFailed: report.sourcesFailed,
    sourcesDisagreeing: report.sourcesDisagreeing,
    detail: digestSource === 'share-link' ? `${linkDetails[report.state] ?? report.detail} No file was checked.` : report.detail,
    warning: 'This report is not a cryptographic signature and does not replace the original file or .ots receipt. Pending or inconclusive results are not Bitcoin confirmation. Independently reverify the receipt.',
  }, null, 2) + '\n';
}

/** Far above any report this app writes (a few KiB). */
const MAX_REPORT_CHARS = 64 * 1024;

type Fields = Record<string, unknown>;
const isFields = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
const matches = (v: unknown, pattern: RegExp): v is string => typeof v === 'string' && pattern.test(v);

const refuse = (message: string): never => {
  throw new UnalteredError('INPUT_INVALID', message);
};

/**
 * Header evidence from a saved verification report, for repeating the comparison offline with verifyWithTrustedHeader.
 * The report is not authenticated: anyone can write one, so this checks its form and that its header, hash and time
 * belong together, nothing more. That the block is in the Bitcoin chain at that height stays the user's own assertion.
 */
export function parseSavedHeaderEvidence(text: string): TrustedHeaderEvidence {
  const invalid = (): never => refuse('This is not a valid Unaltered verification report.');
  if (typeof text !== 'string' || text.length > MAX_REPORT_CHARS) return invalid();
  let report: unknown;
  try {
    report = JSON.parse(text);
  } catch {
    return invalid();
  }
  if (!isFields(report) || report.format !== FORMAT || typeof report.status !== 'string') return invalid();
  if (report.status !== 'VERIFIED') return refuse('This report does not record a confirmed Bitcoin result.');
  const { bitcoin } = report;
  if (!matches(report.fileSha256, /^[0-9a-f]{64}$/) || (report.digestSource !== 'file' && report.digestSource !== 'share-link') || !isFields(bitcoin)) return invalid();
  if (bitcoin.headerHex === undefined) return refuse('This report does not include the block header. Verify the receipt online again to save a new report.');
  const { height, blockHash, headerHex, sourcesAgreeing: hosts } = bitcoin;
  if (typeof height !== 'number' || !matches(blockHash, /^[0-9a-f]{64}$/) || !matches(headerHex, /^[0-9a-f]{160}$/)
    || !Array.isArray(hosts) || !hosts.every((h) => typeof h === 'string' && h !== '') || new Set(hosts).size < MIN_INDEPENDENT_SOURCES) return invalid();
  const evidence: TrustedHeaderEvidence = { height, hashHex: blockHash, raw: fromHex(headerHex) };
  // Also enforces the height range, and refuses a header that does not hash to blockHash.
  if (bitcoin.blockTimeUtc !== blockTimeUtc(checkTrustedHeader(evidence))) return invalid();
  return evidence;
}
