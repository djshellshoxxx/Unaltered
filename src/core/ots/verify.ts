// Verification (FR-7). No code path returns VERIFIED without (a) a matching file digest,
// (b) a replayed commitment that equals the Merkle root of a header agreed by >= minSources independent sources.
import { equalBytes, toHex } from '../bytes';
import { UnalteredError } from '../errors';
import { DEFAULT_EXPLORERS, DEFAULT_MIN_EXPLORERS } from '../net/allowlist';
import type { NetPolicy } from '../net/fetch';
import { blockTimeUtc, esploraSource, headerQuorum, type HeaderSource } from './bitcoin';
import { collectAttestations, parseProof, serializeProof } from './codec';
import { LIMITS, type DetachedProof } from './types';

export type VerifyState = 'VERIFIED' | 'PENDING' | 'NO_MATCH_FILE' | 'INVALID_PROOF' | 'SOURCES_DISAGREE' | 'UNREACHABLE';

export interface VerifyConfig {
  sources: readonly HeaderSource[];
  minSources: number;
  signal?: AbortSignal | undefined;
}

export const defaultVerifyConfig = (net?: Partial<NetPolicy>): VerifyConfig => ({
  sources: DEFAULT_EXPLORERS.map((u) => esploraSource(u, net)),
  minSources: DEFAULT_MIN_EXPLORERS,
});

export interface VerifyReport {
  state: VerifyState;
  bitcoin?: {
    height: number;
    blockTimeUtc: string;
    blockHash: string;
    sourcesAgreeing: string[];
    /** The raw 80-byte header the sources agreed on, as 160 lowercase hex characters. */
    headerHex?: string;
  };
  detail: string;
  /** Calendars named in still-pending attestations. */
  pendingCalendars?: string[];
  /** Explorers that gave no usable answer about the block this result rests on. Absent when all of them did. */
  sourcesFailed?: string[];
  /** SOURCES_DISAGREE only: the explorers grouped by the block they reported. */
  sourcesDisagreeing?: { hosts: string[]; blockHash: string }[];
}

function classify(e: unknown): VerifyReport {
  if (e instanceof UnalteredError && e.code === 'ABORTED') throw e;
  const msg = e instanceof UnalteredError ? e.message : 'The receipt could not be read.';
  return { state: 'INVALID_PROOF', detail: msg };
}

/**
 * Verify an in-memory proof. Its stored commitments are not trusted: the proof is re-encoded and parsed again, so
 * every commitment is replayed from the file digest (FR-7 step 4) and the usual parser caps apply.
 */
export async function verifyProof(fileDigest: Uint8Array, proof: DetachedProof, cfg: VerifyConfig): Promise<VerifyReport> {
  let replayed: DetachedProof;
  try {
    replayed = parseProof(serializeProof(proof));
  } catch (e) {
    return classify(e);
  }
  return verifyParsed(fileDigest, replayed, cfg);
}

/** `proof` must come straight from parseProof, whose commitments are computed while parsing. */
async function verifyParsed(fileDigest: Uint8Array, proof: DetachedProof, cfg: VerifyConfig): Promise<VerifyReport> {
  if (!equalBytes(fileDigest, proof.digest)) {
    return { state: 'NO_MATCH_FILE', detail: 'The receipt is valid but was made for a different file. This file differs from the one that was stamped.' };
  }
  const atts = collectAttestations(proof.root);
  const bitcoin = atts.filter((a) => a.attestation.kind === 'bitcoin');
  const pending = [...new Set(atts.filter((a) => a.attestation.kind === 'pending').map((a) => (a.attestation as { uri: string }).uri))];
  if (atts.length === 0) return { state: 'INVALID_PROOF', detail: 'The receipt does not commit to anything.' };
  if (bitcoin.length === 0) {
    return { state: 'PENDING', detail: 'The file matches the receipt, but it is not anchored in Bitcoin yet. Pending is not proof yet.', pendingCalendars: pending };
  }

  const distinct = new Set(bitcoin.map((b) => `${(b.attestation as { height: number }).height}:${toHex(b.node.msg)}`));
  if (distinct.size > LIMITS.maxDistinctBitcoin) return { state: 'INVALID_PROOF', detail: 'The receipt contains an implausible number of Bitcoin attestations.' };
  // One lookup per height, however many commitments claim it; at most one of them can be that block's Merkle root.
  const claims = new Map<number, Uint8Array[]>();
  for (const { node, attestation } of bitcoin) {
    if (attestation.kind === 'bitcoin') claims.set(attestation.height, [...(claims.get(attestation.height) ?? []), node.msg]);
  }
  const check = (height: number): Promise<VerifyReport> => checkBlock(height, claims.get(height)!, cfg);
  const [earliest, ...later] = [...claims.keys()].sort((a, b) => a - b);
  // Nothing outranks a match in the earliest block, so the others are looked up, all at once, only without one.
  const reports = [await check(earliest!)];
  if (reports[0]!.state !== 'VERIFIED') reports.push(...(await Promise.all(later.map(check))));
  // A source may ignore the signal; a cancelled verification still has no result.
  if (cfg.signal?.aborted) throw new UnalteredError('ABORTED', 'Cancelled.');
  // In ascending height, so the earliest block wins among equals whatever order the answers arrived in.
  return reports.reduce((best, r) => (RANK[r.state] > RANK[best.state] ? r : best));
}

const RANK: Record<VerifyState, number> = { VERIFIED: 4, SOURCES_DISAGREE: 3, UNREACHABLE: 2, INVALID_PROOF: 1, PENDING: 0, NO_MATCH_FILE: 0 };

/** Compare the commitments that claim one height with the header the sources agree on for it. */
async function checkBlock(height: number, commitments: readonly Uint8Array[], cfg: VerifyConfig): Promise<VerifyReport> {
  const q = await headerQuorum(cfg.sources, height, cfg.minSources, cfg.signal);
  const failed = q.failures.length > 0 ? { sourcesFailed: q.failures } : {};
  if (q.state === 'disagree') {
    return {
      state: 'SOURCES_DISAGREE',
      detail: 'The block explorers gave different answers. Do not trust this result; verify with your own Bitcoin node.',
      sourcesDisagreeing: q.groups.map((g) => ({ hosts: g.ids, blockHash: g.hashHex })),
      ...failed,
    };
  }
  if (q.state === 'unreachable') {
    return { state: 'UNREACHABLE', detail: `Could not reach enough independent block explorers (${q.got} answered, at least ${q.need} needed). Try again, or verify with your own Bitcoin node.`, ...failed };
  }
  const { header } = q;
  if (!commitments.some((c) => equalBytes(header.merkleRoot, c))) {
    return { state: 'INVALID_PROOF', detail: 'The receipt does not lead to the Bitcoin block it claims.', ...failed };
  }
  return {
    state: 'VERIFIED',
    bitcoin: { height, blockTimeUtc: blockTimeUtc(header), blockHash: header.hashHex, sourcesAgreeing: q.agreeing, headerHex: toHex(header.raw) },
    detail: 'The file matches the receipt and the receipt is anchored in the Bitcoin blockchain.',
    ...failed,
  };
}

export async function verify(fileDigest: Uint8Array, ots: Uint8Array, cfg: VerifyConfig): Promise<VerifyReport> {
  let proof: DetachedProof;
  try {
    proof = parseProof(ots);
  } catch (e) {
    return classify(e);
  }
  return verifyParsed(fileDigest, proof, cfg);
}

