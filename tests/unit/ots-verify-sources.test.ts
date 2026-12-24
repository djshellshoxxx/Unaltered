// FR-7 step 5 with several Bitcoin attestations: which headers are fetched, in what order results count, and what the
// report says about explorers that failed or disagreed. Synthetic headers and in-memory sources only.
import { sha256 } from '@noble/hashes/sha2.js';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { concat, toHex } from '../../src/core/bytes';
import { UnalteredError } from '../../src/core/errors';
import { esploraSource, type HeaderSource } from '../../src/core/ots/bitcoin';
import { serializeProof } from '../../src/core/ots/codec';
import type { TsNode } from '../../src/core/ots/types';
import { verify, type VerifyReport } from '../../src/core/ots/verify';
import { explorer, makeHeader, routerFetch, text } from '../helpers/chain';

const digest = sha256(new TextEncoder().encode('several blocks'));
const HOSTS = ['mempool.space', 'blockstream.info'] as const;

/** One branch per entry, each ending in its own commitment and claiming the given heights. */
function receipt(...branches: number[][]): { ots: Uint8Array; roots: Uint8Array[] } {
  const roots: Uint8Array[] = [];
  const children = branches.map((heights, i): TsNode['children'][number] => {
    const arg = Uint8Array.of(i + 1);
    const msg = concat(digest, arg);
    const root = sha256(msg);
    roots.push(root);
    const leaf: TsNode = { msg: root, attestations: heights.map((height) => ({ kind: 'bitcoin', height })), children: [] };
    return { op: { kind: 'append', arg }, node: { msg, attestations: [], children: [{ op: { kind: 'sha256' }, node: leaf }] } };
  });
  return { ots: serializeProof({ digest, root: { msg: digest, attestations: [], children } }), roots };
}

const down = (): Promise<Uint8Array> => Promise.reject(new UnalteredError('NET_FAILED', 'Could not reach a server.'));

describe('looking up each block once', () => {
  it('asks every explorer once per height, however many commitments claim it', async () => {
    const { ots, roots } = receipt([500], [500], [500]);
    const asked: string[] = [];
    const sources = HOSTS.map((id): HeaderSource => ({ id, fetchHeader: async (h) => (asked.push(`${id} ${h}`), makeHeader(roots[2]!).raw) }));
    const r = await verify(digest, ots, { sources, minSources: 2 });
    expect(r.state).toBe('VERIFIED');
    expect(asked.sort()).toEqual(['blockstream.info 500', 'mempool.space 500']);
  });

  it('does not look up later blocks once the earliest one matches', async () => {
    const { ots, roots } = receipt([900], [700], [800]);
    const asked: number[] = [];
    const sources = HOSTS.map((id): HeaderSource => ({ id, fetchHeader: async (h) => (asked.push(h), makeHeader(roots[1]!).raw) }));
    const r = await verify(digest, ots, { sources, minSources: 2 });
    expect(r).toMatchObject({ state: 'VERIFIED', bitcoin: { height: 700 } });
    expect(asked).toEqual([700, 700]);
  });

  it('looks up the remaining blocks together, not one after the other', async () => {
    const { ots, roots } = receipt([1], [2], [3], [4]);
    const waiting: (() => void)[] = [];
    const sources = HOSTS.map((id): HeaderSource => ({
      id,
      fetchHeader: (h) => (h === 1 ? down() : new Promise((resolve) => waiting.push(() => resolve(makeHeader(roots[h - 1]!).raw)))),
    }));
    const pending = verify(digest, ots, { sources, minSources: 2 });
    await expect.poll(() => waiting.length).toBe(6);
    // Release the latest block first: the answer must still be the earliest verified one.
    for (const release of waiting.reverse()) release();
    expect(await pending).toMatchObject({ state: 'VERIFIED', bitcoin: { height: 2 } });
  });
});

describe('verdict over several blocks', () => {
  type Kind = 'match' | 'mismatch' | 'disagree' | 'unreachable';
  const kind = fc.constantFrom<Kind>('match', 'mismatch', 'disagree', 'unreachable');

  it('ranks verified (earliest block) > disagree > unreachable > invalid, whatever order the answers arrive in', async () => {
    await fc.assert(fc.asyncProperty(
      fc.uniqueArray(fc.record({ height: fc.nat(900_000), kind }), { minLength: 1, maxLength: 6, selector: (b) => b.height }),
      fc.scheduler(),
      async (blocks, s) => {
        const { ots, roots } = receipt(...blocks.map((b) => [b.height]));
        const answer = (id: string, height: number): Promise<Uint8Array> => {
          const i = blocks.findIndex((b) => b.height === height);
          const { kind: k } = blocks[i]!;
          if (k === 'unreachable' && id === HOSTS[1]) return down();
          const root = k === 'mismatch' ? sha256(roots[i]!) : roots[i]!;
          return Promise.resolve(makeHeader(root, 1_700_000_000, k === 'disagree' && id === HOSTS[1] ? 1 : 0).raw);
        };
        const sources = HOSTS.map((id): HeaderSource => ({ id, fetchHeader: (h) => s.schedule(Promise.resolve()).then(() => answer(id, h)) }));
        const running = verify(digest, ots, { sources, minSources: 2 });
        const r = await s.waitFor(running);
        const having = (k: Kind): number[] => blocks.filter((b) => b.kind === k).map((b) => b.height);
        const state = having('match').length ? 'VERIFIED' : having('disagree').length ? 'SOURCES_DISAGREE' : having('unreachable').length ? 'UNREACHABLE' : 'INVALID_PROOF';
        expect(r.state).toBe(state);
        expect(r.bitcoin?.height).toBe(state === 'VERIFIED' ? Math.min(...having('match')) : undefined);
      },
    ), { seed: 20261224, numRuns: 300 });
  });

  it('does not verify a commitment against the header of another height', async () => {
    const { ots, roots } = receipt([10], [20]);
    const swapped = new Map([[10, roots[1]!], [20, roots[0]!]]);
    const sources = HOSTS.map((id): HeaderSource => ({ id, fetchHeader: async (h) => makeHeader(swapped.get(h)!).raw }));
    const r = await verify(digest, ots, { sources, minSources: 2 });
    expect(r.state).toBe('INVALID_PROOF');
    expect(r.bitcoin).toBeUndefined();
  });
});

describe('cancelling wins over any verdict', () => {
  const ignoring = (roots: Uint8Array[], ac: AbortController, abortAt: number): HeaderSource[] => HOSTS.map((id) => ({
    id,
    // Never looks at the signal, so only verify() itself can honour it.
    fetchHeader: async (h) => {
      if (h === abortAt) ac.abort();
      return makeHeader(roots[h - 1]!).raw;
    },
  }));

  it('when the earliest block would have matched', async () => {
    const { ots, roots } = receipt([1], [2]);
    const ac = new AbortController();
    await expect(verify(digest, ots, { sources: ignoring(roots, ac, 1), minSources: 2, signal: ac.signal })).rejects.toMatchObject({ code: 'ABORTED' });
  });

  it('when a later block would have matched', async () => {
    const { ots, roots } = receipt([1], [2], [3]);
    const ac = new AbortController();
    const shifted = [sha256(roots[0]!), roots[1]!, roots[2]!];
    await expect(verify(digest, ots, { sources: ignoring(shifted, ac, 3), minSources: 2, signal: ac.signal })).rejects.toMatchObject({ code: 'ABORTED' });
  });
});

describe('naming the explorers behind a result', () => {
  const run = (sources: HeaderSource[], ots: Uint8Array): Promise<VerifyReport> => verify(digest, ots, { sources, minSources: 2 });
  const source = (id: string, fetchHeader: () => Promise<Uint8Array>): HeaderSource => ({ id, fetchHeader });

  it('lists the hosts that failed when too few answered', async () => {
    const { ots, roots } = receipt([5]);
    const good = async (): Promise<Uint8Array> => makeHeader(roots[0]!).raw;
    const one = await run([source('mempool.space', good), source('blockstream.info', down)], ots);
    expect(one).toMatchObject({ state: 'UNREACHABLE', sourcesFailed: ['blockstream.info'] });
    expect(one.sourcesDisagreeing).toBeUndefined();
    const none = await run([source('mempool.space', down), source('blockstream.info', down)], ots);
    expect(none.sourcesFailed).toEqual(['mempool.space', 'blockstream.info']);
  });

  it('names no host when too few explorers were selected and all of them answered', async () => {
    const { ots, roots } = receipt([5]);
    const r = await run([source('mempool.space', async () => makeHeader(roots[0]!).raw)], ots);
    expect(r.state).toBe('UNREACHABLE');
    expect(r).not.toHaveProperty('sourcesFailed');
  });

  it('groups the hosts by the block they reported when they disagree', async () => {
    const { ots, roots } = receipt([5]);
    const a = makeHeader(roots[0]!, 1_700_000_000);
    const b = makeHeader(roots[0]!, 1_700_000_001);
    const r = await run([source('a.example', async () => a.raw), source('b.example', async () => b.raw), source('c.example', async () => a.raw), source('d.example', down)], ots);
    expect(r).toMatchObject({ state: 'SOURCES_DISAGREE', sourcesFailed: ['d.example'] });
    expect(r.sourcesDisagreeing).toEqual([{ hosts: ['a.example', 'c.example'], blockHash: a.hashHex }, { hosts: ['b.example'], blockHash: b.hashHex }]);
    expect(r.bitcoin).toBeUndefined();
  });

  it('reports the agreed raw header, and only the extra explorer that failed, for a verified block', async () => {
    const { ots, roots } = receipt([5]);
    const h = makeHeader(roots[0]!);
    const all = await run(HOSTS.map((id) => source(id, async () => h.raw)), ots);
    expect(all).toMatchObject({ state: 'VERIFIED', bitcoin: { blockHash: h.hashHex, headerHex: toHex(h.raw) } });
    expect(all).not.toHaveProperty('sourcesFailed');
    expect(all).not.toHaveProperty('sourcesDisagreeing');
    const extra = await run([...HOSTS.map((id) => source(id, async () => h.raw)), source('third.example', down)], ots);
    expect(extra).toMatchObject({ state: 'VERIFIED', bitcoin: { sourcesAgreeing: [...HOSTS] }, sourcesFailed: ['third.example'] });
  });
});

describe('one set of sources used for several receipts', () => {
  const setup = (fail: (url: URL) => boolean = () => false) => {
    const { ots, roots } = receipt([5]);
    const raw = makeHeader(roots[0]!).raw;
    const asked: string[] = [];
    const fetchImpl = routerFetch((url) => (asked.push(url.host), fail(url) ? text('Too many requests', 429) : null), ...HOSTS.map((h) => explorer(h, { 5: raw })));
    return { ots, asked, config: () => ({ sources: HOSTS.map((h) => esploraSource(`https://${h}`, { fetchImpl })), minSources: 2 }) };
  };

  it('asks an explorer once for a block that several receipts share', async () => {
    const { ots, asked, config } = setup();
    const cfg = config();
    for (let i = 0; i < 4; i++) expect(await verify(digest, ots, cfg)).toMatchObject({ state: 'VERIFIED', bitcoin: { height: 5, sourcesAgreeing: [...HOSTS] } });
    expect(asked).toHaveLength(4); // height and header, from each of two explorers
    await verify(digest, ots, config());
    expect(asked).toHaveLength(8);
  });

  it('asks again after a failure, and never lets one explorer answer for another', async () => {
    let limited = true;
    const { ots, config } = setup((url) => limited && url.host === HOSTS[1]);
    const cfg = config();
    expect(await verify(digest, ots, cfg)).toMatchObject({ state: 'UNREACHABLE', sourcesFailed: [HOSTS[1]] });
    expect((await verify(digest, ots, cfg)).state).toBe('UNREACHABLE');
    limited = false;
    expect((await verify(digest, ots, cfg)).state).toBe('VERIFIED');
  });

  it('hands out copies, so a caller cannot change what a later receipt is compared with', async () => {
    const { ots, config } = setup();
    const cfg = config();
    (await cfg.sources[0]!.fetchHeader(5)).fill(0);
    (await cfg.sources[0]!.fetchHeader(5)).fill(0);
    expect((await verify(digest, ots, cfg)).state).toBe('VERIFIED');
  });
});

describe('one explorer lookup that fails', () => {
  /** Two explorers over the real transport; the first request that matches gets `answer` instead of its reply. */
  const setup = (path: RegExp, answer: () => Response) => {
    const { ots, roots } = receipt([5]);
    const raw = makeHeader(roots[0]!).raw;
    const asked: string[] = [];
    let failed = false;
    const fetchImpl = routerFetch((url) => {
      asked.push(url.href);
      if (failed || url.host !== HOSTS[1] || !path.test(url.pathname)) return null;
      failed = true;
      return answer();
    }, ...HOSTS.map((h) => explorer(h, { 5: raw })));
    const run = (): Promise<VerifyReport> => verify(digest, ots, { sources: HOSTS.map((h) => esploraSource(`https://${h}`, { fetchImpl })), minSources: 2 });
    return { run, asked };
  };
  const dropped = (): never => { throw new TypeError('Failed to fetch'); };
  const lookups = [['block hash', /block-height/], ['header', /\/header$/]] as const;

  for (const [what, path] of lookups) {
    for (const [why, answer] of [['answers 503', () => text('busy', 503)], ['drops the connection', dropped]] as const) {
      it(`is repeated once when the ${what} request ${why}`, async () => {
        const { run, asked } = setup(path, answer);
        const r = await run();
        expect(r).toMatchObject({ state: 'VERIFIED', bitcoin: { sourcesAgreeing: [...HOSTS] } });
        expect(r).not.toHaveProperty('sourcesFailed');
        expect(asked).toHaveLength(5); // four lookups and one repetition
        expect(new Set(asked).size).toBe(4);
      });
    }

    for (const status of [404, 429]) {
      it(`is not repeated when the ${what} request is answered with ${status}`, async () => {
        const { run, asked } = setup(path, () => text('no', status));
        expect(await run()).toMatchObject({ state: 'UNREACHABLE', sourcesFailed: [HOSTS[1]] });
        expect(new Set(asked).size).toBe(asked.length);
      });
    }
  }
});
