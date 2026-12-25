// Block header sources and quorum logic (FR-7 step 5, ADR-006).
// We fetch the raw 80-byte header from each explorer and read the Merkle root and time from the bytes
// ourselves, after checking that the header hashes to the block hash the explorer claimed.
import { sha256 } from '@noble/hashes/sha2.js';
import { equalBytes, fromHex, reversed, toHex } from '../bytes';
import { UnalteredError } from '../errors';
import { netFetchRetry, type NetPolicy } from '../net/fetch';

export interface BlockHeader {
  raw: Uint8Array;
  /** Block hash in display (big-endian) hex. */
  hashHex: string;
  /** Merkle root in internal byte order: the value OpenTimestamps commits to. */
  merkleRoot: Uint8Array;
  /** Unix seconds as set by the miner. */
  time: number;
}

export interface HeaderSource {
  /** Distinct identity for quorum counting (the host). */
  readonly id: string;
  fetchHeader(height: number, signal?: AbortSignal): Promise<Uint8Array>;
}

export function parseHeader(raw: Uint8Array): BlockHeader {
  if (!(raw instanceof Uint8Array) || raw.length !== 80) throw new UnalteredError('SOURCE_INVALID', 'A block header had the wrong size.');
  // Buffer.slice() aliases its input; copy to a plain Uint8Array before deriving identity or retaining any fields.
  const snapshot = Uint8Array.from(raw);
  const dv = new DataView(snapshot.buffer, snapshot.byteOffset, snapshot.byteLength);
  const hash = sha256(sha256(snapshot));
  return {
    raw: snapshot,
    hashHex: toHex(reversed(hash)),
    merkleRoot: snapshot.slice(36, 68),
    time: dv.getUint32(68, true),
  };
}

/** Block time as reports show it: UTC, whole seconds. */
export const blockTimeUtc = (header: BlockHeader): string => new Date(header.time * 1000).toISOString().replace('.000Z', 'Z');

const HEX64 = /^[0-9a-f]{64}$/;
const HEX160 = /^[0-9a-f]{160}$/;

/**
 * Esplora-compatible API (mempool.space, blockstream.info). A source remembers the headers it received, never failures:
 * files stamped together share a block, so use one set of sources for all receipts of a run and a new one per run.
 */
export function esploraSource(baseUrl: string, net?: Partial<NetPolicy>): HeaderSource {
  const base = baseUrl.replace(/\/+$/, '');
  const id = new URL(base).host;
  const text = async (path: string, signal?: AbortSignal): Promise<string> => {
    const res = await netFetchRetry(`${base}${path}`, { signal }, { maxBytes: 4096, ...net });
    if (res.status !== 200) throw new UnalteredError('NET_HTTP', `A block explorer answered with status ${res.status}.`);
    return new TextDecoder().decode(res.bytes).trim().toLowerCase();
  };
  const lookUp = async (height: number, signal?: AbortSignal): Promise<Uint8Array> => {
    if (!Number.isSafeInteger(height) || height < 0) throw new UnalteredError('INPUT_INVALID', 'Invalid block height.');
    const hash = await text(`/api/block-height/${height}`, signal);
    if (!HEX64.test(hash)) throw new UnalteredError('SOURCE_INVALID', 'A block explorer sent an invalid block hash.');
    const hdr = await text(`/api/block/${hash}/header`, signal);
    if (!HEX160.test(hdr)) throw new UnalteredError('SOURCE_INVALID', 'A block explorer sent an invalid block header.');
    const raw = fromHex(hdr);
    if (parseHeader(raw).hashHex !== hash) throw new UnalteredError('SOURCE_INVALID', 'A block explorer sent a header that does not match its block hash.');
    return raw;
  };
  const known = new Map<number, Uint8Array>();
  return {
    id,
    async fetchHeader(height, signal) {
      const raw = known.get(height) ?? (await lookUp(height, signal));
      known.set(height, raw);
      return raw.slice();
    },
  };
}

/** `failures`: the sources that gave no usable answer. */
export type QuorumOutcome = { failures: string[] } & (
  | { state: 'agreed'; header: BlockHeader; agreeing: string[] }
  | { state: 'disagree'; groups: { ids: string[]; hashHex: string }[] }
  | { state: 'unreachable'; got: number; need: number }
);

/** FR-7 step 5 and ADR-006: agreement always needs at least this many independent sources. */
export const MIN_INDEPENDENT_SOURCES = 2;

/**
 * Ask every source; require `minSources` distinct sources (never fewer than two), all of which must return the
 * identical header. A lower, non-numeric or NaN minimum falls back to two.
 */
export async function headerQuorum(
  sources: readonly HeaderSource[],
  height: number,
  minSources: number,
  signal?: AbortSignal,
): Promise<QuorumOutcome> {
  const need = minSources > MIN_INDEPENDENT_SOURCES ? Math.ceil(minSources) : MIN_INDEPENDENT_SOURCES;
  const unique = new Map<string, HeaderSource>();
  for (const s of sources) if (!unique.has(s.id)) unique.set(s.id, s);
  const settled = await Promise.allSettled([...unique.values()].map(async (s) => ({ id: s.id, raw: await s.fetchHeader(height, signal) })));
  const ok: { id: string; raw: Uint8Array }[] = [];
  const failures: string[] = [];
  for (const [i, r] of settled.entries()) {
    if (r.status === 'fulfilled') ok.push(r.value);
    else {
      if (r.reason instanceof UnalteredError && r.reason.code === 'ABORTED') throw r.reason;
      failures.push([...unique.keys()][i]!);
    }
  }
  const groups: { raw: Uint8Array; ids: string[] }[] = [];
  for (const o of ok) {
    const g = groups.find((x) => equalBytes(x.raw, o.raw));
    if (g) g.ids.push(o.id);
    else groups.push({ raw: o.raw, ids: [o.id] });
  }
  if (groups.length > 1) return { state: 'disagree', failures, groups: groups.map((g) => ({ ids: g.ids, hashHex: parseHeader(g.raw).hashHex })) };
  if (ok.length < need || groups.length === 0) return { state: 'unreachable', got: ok.length, need, failures };
  return { state: 'agreed', failures, header: parseHeader(groups[0]!.raw), agreeing: groups[0]!.ids };
}
